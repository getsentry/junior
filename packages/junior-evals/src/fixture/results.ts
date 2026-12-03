/**
 * Call results read through Junior's reporting API, the way the dashboard
 * reads a Conversation. Tests never read stored rows directly.
 */
import { markdownPlainText } from "@sentry/junior-plugin-api";
import type * as z from "zod";
import {
  conversationDetailReportSchema,
  conversationPendingMessagesReportSchema,
  conversationWatchesReportSchema,
} from "@/api/schema";
import {
  CODE_MODE_CALL_STATUS_TEXT,
  CODEMODE_TOOL_NAME,
  type CodeModeCallStatus,
} from "@/chat/codemode/result";
import {
  serializeError,
  toJsonValue,
  type HarnessRun,
  type TranscriptEvent,
  type UsageSummary,
} from "vitest-evals/harness";
import type { CapturedSlackApiCall } from "@junior-tests/msw/captured-slack-api-calls";
import type { RequestApp, SlackPost } from "./slack";
import { EARLIER_MESSAGES_KEY, type VisibleMessage } from "./judge";

/** Header that selects the signed-in person for a fixture API request. */
export const VIEWER_HEADER = "x-fixture-viewer";

type ConversationDetail = z.infer<typeof conversationDetailReportSchema>;
type ReportEvent = ConversationDetail["events"][number];

/** An assistant message that people saw. */
export interface Reply {
  /** The Slack channel of the post. Web replies have none. */
  channelId?: string;
  conversationId: string;
  messageId: string;
  text: string;
}

/** One agent tool call with its result. */
export interface ToolCall {
  input?: unknown;
  name: string;
  output?: unknown;
  status: "completed" | "error" | "running";
  toolCallId: string;
}

const SCRIPT_CALL_STATUS = new Map(
  Object.entries(CODE_MODE_CALL_STATUS_TEXT).map(([status, text]) => [
    text,
    status as CodeModeCallStatus,
  ]),
);

/**
 * The tool calls that a `codemode` script made, read from its result text
 * (`renderResult` in `chat/tools/codemode.ts`): a status line, `Tool calls (N):`,
 * then `<i>. <tool>: <status>` for each call, with indented notes. The
 * reporting API does not return script arguments, so the calls have no
 * `input`. A call that did not start is not a call.
 */
function scriptToolCalls(call: ToolCall): ToolCall[] {
  const lines = typeof call.output === "string" ? call.output.split("\n") : [];
  const count = /^Tool calls \((\d+)\):$/.exec(lines[1] ?? "")?.[1];
  if (!lines[0]?.startsWith("Script ") || !count) return [];
  const calls: ToolCall[] = [];
  let index = 0;
  for (const line of lines.slice(2)) {
    if (index === Number(count)) break;
    if (line.startsWith(" ")) continue;
    const match = /^(\d+)\. (\S+): (.+)$/.exec(line);
    const status = match && SCRIPT_CALL_STATUS.get(match[3]!);
    if (!status || Number(match[1]) !== index + 1) break;
    index += 1;
    if (status === "not_started") continue;
    calls.push({
      name: match[2]!,
      status: status === "ok" ? "completed" : "error",
      toolCallId: `${call.toolCallId}/${index}`,
    });
  }
  return calls;
}

/**
 * Calls of one tool in any state across the results of several calls. The
 * agent runs deferred tools through `executeTool`; those calls count as calls
 * of the inner tool, with its arguments as `input`. Calls that a `codemode`
 * script made count too, without `input`.
 */
export function toolCallsOf(
  name: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return results
    .flatMap((result) => result.toolCalls)
    .flatMap((call) => {
      if (call.name === name) return [call];
      if (call.name === CODEMODE_TOOL_NAME) {
        return scriptToolCalls(call).filter((inner) => inner.name === name);
      }
      const deferred = call.input as
        | { arguments?: unknown; tool_name?: unknown }
        | undefined;
      return call.name === "executeTool" && deferred?.tool_name === name
        ? [{ ...call, input: deferred.arguments, name }]
        : [];
    });
}

/** Completed calls of one tool across the results of several calls. */
export function completedToolCalls(
  name: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return toolCallsOf(name, ...results).filter(
    (call) => call.status === "completed",
  );
}

/** Names of the skills that completed `loadSkill` calls loaded. */
export function loadedSkillNames(
  ...results: Array<{ toolCalls: ToolCall[] }>
): unknown[] {
  return completedToolCalls("loadSkill", ...results).map(
    (call) => (call.input as { skill_name?: unknown } | undefined)?.skill_name,
  );
}

/**
 * Calls of one MCP tool in any state, such as
 * `mcp__eval-tracker__search-tickets`, across the results of several calls.
 * A call that Guardian rejects has the `error` status.
 */
export function mcpToolCallsOf(
  toolName: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return toolCallsOf("callMcpTool", ...results).filter(
    (call) =>
      (call.input as { tool_name?: unknown } | undefined)?.tool_name ===
      toolName,
  );
}

/** Completed calls of one MCP tool across the results of several calls. */
export function completedMcpToolCalls(
  toolName: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return mcpToolCallsOf(toolName, ...results).filter(
    (call) => call.status === "completed",
  );
}

/**
 * The result of a tool call. The reporting API returns JSON results as text,
 * so this parses them.
 */
export function toolOutput(call: ToolCall): unknown {
  if (typeof call.output !== "string") return call.output;
  try {
    return JSON.parse(call.output) as unknown;
  } catch {
    return call.output;
  }
}

/** Turn states of the reporting API. A turn that waits for authorization stays `started`. */
export type TurnStatus =
  | "blocked"
  | "failed"
  | "no_reply"
  | "started"
  | "succeeded";

export interface Turn {
  /** Time from the start of the turn to its last state, once it has ended. */
  durationMs?: number;
  replies: Reply[];
  status: TurnStatus;
  toolCalls: ToolCall[];
  turnId: string;
}

/** What one call added to a Conversation. */
export interface CallEvents {
  /** Times Junior replaced agent history with a summary. */
  compactions: number;
  /** Text of each compaction summary, for checks that the answer is not in it. */
  compactionSummaries: string[];
  lastSeq: number;
  replies: Reply[];
  toolCalls: ToolCall[];
  turns: Turn[];
  /** User and assistant messages in order, for judges and reports. */
  visibleMessages: VisibleMessage[];
}

/** Read one Conversation through `GET /api/conversations/:id`. */
export async function readConversationDetail(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<ConversationDetail> {
  const response = await api.request(
    `/api/conversations/${encodeURIComponent(conversationId)}?limit=1000`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Conversation detail returned ${response.status}: ${await response.text()}`,
    );
  }
  return conversationDetailReportSchema.parse(await response.json());
}

/** Slack user ids of the participants that the dashboard lists. */
export function participantSlackUserIds(detail: ConversationDetail): string[] {
  return (detail.participants ?? []).flatMap((participant) =>
    participant.slackUserId ? [participant.slackUserId] : [],
  );
}

type CallTranscriptSource = {
  conversationId: string;
  viewerEmail: string;
  lastSeq: number;
  started: boolean;
};

/** Preserve a failed call's partial transcript and its original error. */
export async function readFailedCallRun(args: {
  api: RequestApp;
  target: CallTranscriptSource | (() => CallTranscriptSource);
  calls: ReportCall[];
  error: unknown;
  usage: FixtureUsage;
  startedAtMs: number;
}): Promise<HarnessRun> {
  const errors = [serializeError(args.error)];
  const calls = [...args.calls];
  let usage = args.usage;
  try {
    const record =
      typeof args.target === "function" ? args.target() : args.target;
    if (record.started) {
      const detail = await readConversationDetail(
        args.api,
        record.conversationId,
        record.viewerEmail,
      );
      const events = readCallEvents({
        afterSeq: record.lastSeq,
        conversationId: record.conversationId,
        detail,
      });
      calls.push({
        conversationId: record.conversationId,
        events: toTranscriptEvents(events.visibleMessages, events.toolCalls),
        turns: events.turns,
      });
      // The failed call spent model usage too, often the most.
      usage = {
        ...usage,
        modelUsage: {
          ...usage.modelUsage,
          [record.conversationId]: detail.modelUsage ?? [],
        },
      };
    }
  } catch (snapshotError) {
    errors.push(serializeError(snapshotError));
  }
  return {
    ...combinedRun(calls, usage, args.startedAtMs),
    errors,
  };
}

/**
 * Ids of the active Watches of one Conversation, read through
 * `GET /api/conversations/:id/watches`.
 */
export async function readWatchIds(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<string[]> {
  const response = await api.request(
    `/api/conversations/${encodeURIComponent(conversationId)}/watches`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Watches returned ${response.status}: ${await response.text()}`,
    );
  }
  const { watches } = conversationWatchesReportSchema.parse(
    await response.json(),
  );
  return watches.map((watch) => watch.id);
}

/** The connect prompt that the dashboard shows to a person. */
export interface AuthorizationPrompt {
  label: string;
  url: string;
}

/**
 * Read the connect prompt of one Conversation through
 * `GET /api/conversations/:id/pending-messages`, as the dashboard does.
 */
export async function readAuthorizationPrompt(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<AuthorizationPrompt | undefined> {
  const response = await api.request(
    `/api/conversations/${encodeURIComponent(conversationId)}/pending-messages`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Pending messages returned ${response.status}: ${await response.text()}`,
    );
  }
  const { authorization } = conversationPendingMessagesReportSchema.parse(
    await response.json(),
  );
  return authorization
    ? { label: authorization.label, url: authorization.authorizationUrl }
    : undefined;
}

/** Sequence before a Conversation's first event. */
export const BEFORE_FIRST_EVENT = -1;

/** Return the last event sequence of a Conversation. */
export function lastEventSeq(detail: ConversationDetail): number {
  return detail.events.at(-1)?.seq ?? BEFORE_FIRST_EVENT;
}

function authorName(event: ReportEvent): string | undefined {
  if (event.data.type !== "message") return undefined;
  const identity = event.data.actorIdentity;
  return identity?.fullName ?? identity?.slackUserName;
}

/** Collect the replies, tool calls, and turns after `afterSeq`. */
export function readCallEvents(args: {
  afterSeq: number;
  conversationId: string;
  detail: ConversationDetail;
}): CallEvents {
  const replies: Reply[] = [];
  const visibleMessages: VisibleMessage[] = [];
  const turns = new Map<string, Turn>();
  const toolCalls = new Map<string, ToolCall>();
  const turnToolCallIds = new Map<Turn, string[]>();
  let currentTurn: Turn | undefined;
  const turnStartedAtMs = new Map<Turn, number>();
  let compactions = 0;
  const compactionSummaries: string[] = [];
  let lastSeq = args.afterSeq;

  for (const event of args.detail.events) {
    if (event.seq <= args.afterSeq) continue;
    lastSeq = event.seq;
    const data = event.data;
    if (data.type === "turn_lifecycle") {
      const turn = turns.get(data.turnId) ?? {
        replies: [],
        status: data.state,
        toolCalls: [],
        turnId: data.turnId,
      };
      turn.status = data.state;
      turns.set(data.turnId, turn);
      if (!turnToolCallIds.has(turn)) turnToolCallIds.set(turn, []);
      const atMs = Date.parse(event.createdAt);
      if (data.state === "started") {
        currentTurn = turn;
        if (!turnStartedAtMs.has(turn)) turnStartedAtMs.set(turn, atMs);
      } else {
        const startedAtMs = turnStartedAtMs.get(turn);
        if (startedAtMs !== undefined) turn.durationMs = atMs - startedAtMs;
        if (currentTurn === turn) currentTurn = undefined;
      }
      continue;
    }
    if (data.type === "message" && data.text !== undefined) {
      if (data.role === "assistant") {
        const reply = {
          conversationId: args.conversationId,
          messageId: data.messageId,
          text: data.text,
        };
        replies.push(reply);
        currentTurn?.replies.push(reply);
        visibleMessages.push({ content: data.text, role: "assistant" });
      } else if (data.role === "user") {
        const author = authorName(event);
        visibleMessages.push({
          content: data.text,
          role: "user",
          ...(author ? { author } : undefined),
        });
      }
      continue;
    }
    if (data.type === "tool_calls") {
      for (const call of data.calls) {
        const existing = toolCalls.get(call.toolCallId);
        toolCalls.set(call.toolCallId, {
          name: call.name,
          status: call.status,
          toolCallId: call.toolCallId,
          input: existing?.input ?? call.input,
          output: call.output ?? existing?.output,
        });
        if (!existing && currentTurn) {
          turnToolCallIds.get(currentTurn)?.push(call.toolCallId);
        }
      }
      continue;
    }
    if (data.type === "compaction") {
      compactions += 1;
      if (data.summary) compactionSummaries.push(data.summary);
      continue;
    }
  }

  for (const turn of turns.values()) {
    turn.toolCalls = (turnToolCallIds.get(turn) ?? []).flatMap((id) => {
      const call = toolCalls.get(id);
      return call ? [call] : [];
    });
  }

  return {
    compactions,
    compactionSummaries,
    lastSeq,
    replies,
    toolCalls: [...toolCalls.values()],
    turns: [...turns.values()],
    visibleMessages,
  };
}

/**
 * Compare a Slack post with a stored reply by their words. Slack rendering
 * changes formatting and links references, such as `owner/repo#1`. Only the
 * text of the parsed Markdown counts, so code fences drop: a split inside a
 * code block closes the block at the end of a post and opens it again in the
 * next post.
 */
function comparableText(text: string): string {
  return markdownPlainText(
    text
      .replace(/<[^|>]+\|([^>]*)>/g, "$1")
      .replace(/<(https?:\/\/[^>]+)>/g, "$1"),
  );
}

/** What one call did in a Slack thread, read from its Slack API calls. */
export function slackThreadEffects(
  slackCalls: CapturedSlackApiCall[],
  thread: { channelId: string; threadTs: string } | undefined,
): {
  files: string[];
  reactions: string[];
  statuses: string[];
  threadTitles: string[];
} {
  // Slack reactions are sets; ingress and the worker can add the same one.
  const reactions = [
    ...new Set(
      slackCalls.flatMap((captured) =>
        captured.method === "reactions.add" &&
        captured.params["channel"] === thread?.channelId &&
        typeof captured.params["name"] === "string"
          ? [
              `${String(captured.params["timestamp"])}:${captured.params["name"]}`,
            ]
          : [],
      ),
    ),
  ].map((key) => key.slice(key.indexOf(":") + 1));
  const files = slackCalls.flatMap((captured) =>
    captured.method === "files.completeUploadExternal" &&
    captured.params["channel_id"] === thread?.channelId &&
    captured.params["thread_ts"] === thread?.threadTs &&
    Array.isArray(captured.params["files"])
      ? captured.params["files"].map((file: { title?: unknown }) =>
          String(file.title),
        )
      : [],
  );
  const threadCalls = (method: string) =>
    slackCalls.filter(
      (captured) =>
        captured.method === method &&
        captured.params["channel_id"] === thread?.channelId &&
        captured.params["thread_ts"] === thread?.threadTs,
    );
  const statuses = threadCalls("assistant.threads.setStatus").map((captured) =>
    String(captured.params["status"]),
  );
  const threadTitles = threadCalls("assistant.threads.setTitle").map(
    (captured) => String(captured.params["title"]),
  );
  return { files, reactions, statuses, threadTitles };
}

/**
 * Use Slack thread posts as the replies of a Slack call. Delivery splits a
 * long reply into several posts; consecutive posts that make up one stored
 * reply are one reply. A matched reply keeps the stored message id, so
 * `fork()` can use it.
 */
export function slackCallReplies(args: {
  conversationId: string;
  durable: { replies: Reply[]; visibleMessages: VisibleMessage[] };
  posts: SlackPost[];
}): { replies: Reply[]; visibleMessages: VisibleMessage[] } {
  const unmatched = [...args.durable.replies];
  const postTexts = args.posts.map(({ text }) => comparableText(text));
  // The number of posts from `start` that make up the stored reply.
  const postCount = (start: number, reply: Reply): number => {
    const target = comparableText(reply.text);
    if (!postTexts[start]) return 0;
    let joined = "";
    for (let end = start; end < postTexts.length; end += 1) {
      joined = joined ? `${joined} ${postTexts[end]}` : postTexts[end]!;
      if (joined === target) return end - start + 1;
      if (!target.startsWith(joined)) return 0;
    }
    return 0;
  };
  const extra: VisibleMessage[] = [];
  const replies: Reply[] = [];
  for (let start = 0; start < args.posts.length;) {
    let count = 0;
    const index = unmatched.findIndex((reply) => {
      count = postCount(start, reply);
      return count > 0;
    });
    const durable = index >= 0 ? unmatched.splice(index, 1)[0] : undefined;
    const posts = args.posts.slice(start, start + Math.max(count, 1));
    const first = posts[0]!;
    const text = posts.map((post) => post.text).join("\n");
    if (!durable) extra.push({ content: text, role: "assistant" });
    replies.push({
      channelId: first.channel,
      conversationId: args.conversationId,
      messageId: durable?.messageId ?? `slack:${first.ts}`,
      text,
    });
    start += posts.length;
  }
  return {
    replies,
    visibleMessages: [...args.durable.visibleMessages, ...extra],
  };
}

function toTranscriptEvents(
  messages: VisibleMessage[],
  toolCalls: ToolCall[],
): TranscriptEvent[] {
  return [
    ...messages.map((message): TranscriptEvent => ({
      type: "message",
      role: message.role,
      content: message.content,
      ...(message.author
        ? { metadata: { author_name: message.author } }
        : undefined),
    })),
    ...toolCalls.flatMap((toolCall): TranscriptEvent[] => {
      const input = toJsonValue(toolCall.input);
      const output = toJsonValue(toolCall.output) ?? null;
      const call: TranscriptEvent = {
        type: "tool_call",
        id: toolCall.toolCallId,
        name: toolCall.name,
        ...(input && typeof input === "object" && !Array.isArray(input)
          ? { arguments: input }
          : undefined),
      };
      if (toolCall.status === "running") return [call];
      return [
        call,
        {
          type: "tool_result",
          toolCallId: toolCall.toolCallId,
          name: toolCall.name,
          ...(toolCall.status === "error"
            ? { error: { message: JSON.stringify(output) } }
            : { content: output }),
        },
      ];
    }),
  ];
}

type ModelUsage = NonNullable<ConversationDetail["modelUsage"]>[number];

/** Model use the fixture can see, for the eval report. */
export interface FixtureUsage {
  /** Agent model usage of each Conversation, from the reporting API. */
  modelUsage: Record<string, ModelUsage[]>;
  /** Agent model requests that the AI Gateway observer saw. */
  agentModelRequests: number;
  gatewayRequests: Record<string, number>;
}

/** Sum the agent model usage of every Conversation of the test. */
function usageSummary(usage: FixtureUsage, toolCalls: number): UsageSummary {
  const entries = Object.values(usage.modelUsage).flat();
  const sum = (read: (usage: ModelUsage["usage"]) => number | undefined) =>
    entries.reduce((total, entry) => total + (read(entry.usage) ?? 0), 0);
  const models = [...new Set(entries.map((entry) => entry.modelId))].sort();
  return {
    provider: "vercel-ai-gateway",
    ...(models.length > 0 ? { model: models.join(", ") } : undefined),
    inputTokens: sum((entry) => entry.inputTokens),
    outputTokens: sum((entry) => entry.outputTokens),
    reasoningTokens: sum((entry) => entry.reasoningTokens),
    totalTokens: sum((entry) => entry.totalTokens),
    toolCalls,
    metadata: {
      costUsd: sum((entry) => entry.cost?.total),
      cachedInputTokens: sum((entry) => entry.cachedInputTokens),
      cacheCreationTokens: sum((entry) => entry.cacheCreationTokens),
      llmCalls: usage.agentModelRequests,
      gatewayRequests: usage.gatewayRequests,
    },
  };
}

/** The vitest-evals run for one call. */
export function toHarnessRun(args: {
  conversationId: string;
  /** User-visible messages before the call, as context for judges. */
  earlier: VisibleMessage[];
  usage: FixtureUsage;
  messages: VisibleMessage[];
  startedAtMs: number;
  toolCalls: ToolCall[];
}): HarnessRun {
  return {
    // The replies of the call, which a failed judge assertion prints.
    output: args.messages
      .filter((message) => message.role === "assistant")
      .map((message) => message.content)
      .join("\n\n"),
    session: {
      events: toTranscriptEvents(args.messages, args.toolCalls),
      metadata: {
        conversation_ids: [args.conversationId],
        [EARLIER_MESSAGES_KEY]: args.earlier.map((message) => ({ ...message })),
      },
    },
    usage: usageSummary(args.usage, args.toolCalls.length),
    timings: { totalMs: Date.now() - args.startedAtMs },
    errors: [],
  };
}

/** What the eval report keeps of one call. */
export interface ReportCall {
  conversationId: string;
  events: TranscriptEvent[];
  turns: Turn[];
}

/** One vitest-evals run with every call of the test, for the eval report. */
export function combinedRun(
  calls: ReportCall[],
  usage: FixtureUsage,
  startedAtMs: number,
): HarnessRun {
  const events = calls.flatMap((entry) => entry.events);
  return {
    session: {
      events,
      metadata: {
        conversation_ids: [
          ...new Set(calls.map((entry) => entry.conversationId)),
        ],
      },
    },
    usage: usageSummary(
      usage,
      events.filter((event) => event.type === "tool_call").length,
    ),
    timings: {
      totalMs: Date.now() - startedAtMs,
      metadata: {
        // Turns of every call, in order. A turn that did not end has none.
        turnMs: calls.flatMap((entry) =>
          entry.turns.flatMap((turn) =>
            turn.durationMs === undefined ? [] : [turn.durationMs],
          ),
        ),
      },
    },
    errors: [],
  };
}
