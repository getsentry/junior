import { markdownPlainText } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  buttonUserInputField,
  inboxItemQuestion,
  inboxItemSchema,
  threadDetailReportSchema,
  threadPendingMessagesReportSchema,
  threadWatchesReportSchema,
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
} from "vitest-evals/harness";
import type { CapturedSlackApiCall } from "@junior-tests/msw/captured-slack-api-calls";
import type { RequestApp, SlackPost } from "./slack";
import { EARLIER_MESSAGES_KEY, type VisibleMessage } from "./judge";

export const VIEWER_HEADER = "x-fixture-viewer";

type ThreadDetail = z.infer<typeof threadDetailReportSchema>;
type ReportEvent = ThreadDetail["events"][number];

export interface Reply {
  channelId?: string;
  conversationId: string;
  messageId: string;
  text: string;
}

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

export function completedToolCalls(
  name: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return toolCallsOf(name, ...results).filter(
    (call) => call.status === "completed",
  );
}

export function loadedSkillNames(
  ...results: Array<{ toolCalls: ToolCall[] }>
): unknown[] {
  return completedToolCalls("loadSkill", ...results).map(
    (call) => (call.input as { skill_name?: unknown } | undefined)?.skill_name,
  );
}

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

export function completedMcpToolCalls(
  toolName: string,
  ...results: Array<{ toolCalls: ToolCall[] }>
): ToolCall[] {
  return mcpToolCallsOf(toolName, ...results).filter(
    (call) => call.status === "completed",
  );
}

export function toolOutput(call: ToolCall): unknown {
  if (typeof call.output !== "string") return call.output;
  try {
    return JSON.parse(call.output) as unknown;
  } catch {
    return call.output;
  }
}

/** Read the actual buttons and identifiers to answer a question in the app. */
export function questionButtons(call: ToolCall) {
  const { item } = z
    .object({
      item: inboxItemSchema.pick({ id: true, request: true }).strip(),
    })
    .parse(toolOutput(call));
  const question = inboxItemQuestion(item.request);
  const field = question && buttonUserInputField(question);
  if (!field) throw new Error("Expected a question with buttons.");
  return { id: item.id, field };
}

export type TurnStatus =
  | "blocked"
  | "failed"
  | "no_reply"
  | "started"
  | "succeeded";

export interface Turn {
  durationMs?: number;
  replies: Reply[];
  status: TurnStatus;
  toolCalls: ToolCall[];
  turnId: string;
}

export interface CallEvents {
  compactions: number;
  compactionSummaries: string[];
  lastSeq: number;
  replies: Reply[];
  toolCalls: ToolCall[];
  turns: Turn[];
  visibleMessages: VisibleMessage[];
}

export async function readThreadDetail(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<ThreadDetail> {
  const response = await api.request(
    `/api/threads/${encodeURIComponent(conversationId)}?limit=1000`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Conversation detail returned ${response.status}: ${await response.text()}`,
    );
  }
  return threadDetailReportSchema.parse(await response.json());
}

export function participantSlackUserIds(detail: ThreadDetail): string[] {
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
  try {
    const record =
      typeof args.target === "function" ? args.target() : args.target;
    if (record.started) {
      const detail = await readThreadDetail(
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
    }
  } catch (snapshotError) {
    errors.push(serializeError(snapshotError));
  }
  return {
    ...combinedRun(calls, args.usage, args.startedAtMs),
    errors,
  };
}

export async function readWatchIds(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<string[]> {
  const response = await api.request(
    `/api/threads/${encodeURIComponent(conversationId)}/watches`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Watches returned ${response.status}: ${await response.text()}`,
    );
  }
  const { watches } = threadWatchesReportSchema.parse(await response.json());
  return watches.map((watch) => watch.id);
}

export interface AuthorizationPrompt {
  label: string;
  url: string;
}

export async function readAuthorizationPrompt(
  api: RequestApp,
  conversationId: string,
  viewerEmail: string,
): Promise<AuthorizationPrompt | undefined> {
  const response = await api.request(
    `/api/threads/${encodeURIComponent(conversationId)}/queued-messages`,
    { headers: { [VIEWER_HEADER]: viewerEmail } },
  );
  if (response.status !== 200) {
    throw new Error(
      `Pending messages returned ${response.status}: ${await response.text()}`,
    );
  }
  const { authorization } = threadPendingMessagesReportSchema.parse(
    await response.json(),
  );
  return authorization
    ? { label: authorization.label, url: authorization.authorizationUrl }
    : undefined;
}

export const BEFORE_FIRST_EVENT = -1;

export function lastEventSeq(detail: ThreadDetail): number {
  return detail.events.at(-1)?.seq ?? BEFORE_FIRST_EVENT;
}

function authorName(event: ReportEvent): string | undefined {
  if (event.data.type !== "message") return undefined;
  const identity = event.data.actorIdentity;
  return identity?.fullName ?? identity?.slackUserName;
}

export function readCallEvents(args: {
  afterSeq: number;
  conversationId: string;
  detail: ThreadDetail;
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

function comparableText(text: string): string {
  return markdownPlainText(
    text
      .replace(/<[^|>]+\|([^>]*)>/g, "$1")
      .replace(/<(https?:\/\/[^>]+)>/g, "$1"),
  );
}

export function slackThreadEffects(
  slackCalls: CapturedSlackApiCall[],
  thread: { channelId: string; threadTs: string } | undefined,
): {
  files: string[];
  reactions: string[];
  statuses: string[];
  threadTitles: string[];
} {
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

export function slackCallReplies(args: {
  conversationId: string;
  durable: { replies: Reply[]; visibleMessages: VisibleMessage[] };
  posts: SlackPost[];
}): { replies: Reply[]; visibleMessages: VisibleMessage[] } {
  const unmatched = [...args.durable.replies];
  const postTexts = args.posts.map(({ text }) => comparableText(text));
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

export interface FixtureUsage {
  gatewayRequests: Record<string, number>;
}

export function toHarnessRun(args: {
  conversationId: string;
  earlier: VisibleMessage[];
  usage: FixtureUsage;
  messages: VisibleMessage[];
  startedAtMs: number;
  toolCalls: ToolCall[];
}): HarnessRun {
  return {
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
    usage: {
      toolCalls: args.toolCalls.length,
      metadata: { gatewayRequests: args.usage.gatewayRequests },
    },
    timings: { totalMs: Date.now() - args.startedAtMs },
    errors: [],
  };
}

export interface ReportCall {
  conversationId: string;
  events: TranscriptEvent[];
  turns: Turn[];
}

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
    usage: {
      toolCalls: events.filter((event) => event.type === "tool_call").length,
      metadata: { gatewayRequests: usage.gatewayRequests },
    },
    timings: {
      totalMs: Date.now() - startedAtMs,
      metadata: {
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
