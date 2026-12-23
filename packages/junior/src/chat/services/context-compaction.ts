import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  escapeTagTextAndQuotes,
  findTag,
  startsWithTag,
  stripTags,
} from "@sentry/junior-plugin-api";
import { unwrapCurrentInstruction } from "@/chat/current-instruction";
import { renderThreadContext } from "@/chat/input-tags";
import type { PiMessage } from "@/core/model/pi-messages";
import { foldSystemMessages } from "@/chat/pi/agent-history";
import type { ContextSummary } from "@/chat/services/context-summary";
import {
  calculateContextCompactionTargetTokens,
  calculateContextCompactionTriggerTokens,
  calculateContextInputLimitTokens,
  getModelContextBudget,
  type ModelContextBudget,
} from "@/chat/services/context-budget";
import {
  estimateTextTokens,
  textCharsForTokens,
} from "@/chat/services/token-estimate";
import {
  contextProvenance,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import {
  type CompactContextResult,
  type CompactionPlan,
  type CompactionWrite,
} from "@/chat/services/context-compaction-plan";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import { loadThreadProjection } from "@/threads/projection";
import {
  isStandaloneRuntimeContextMessage,
  retainRuntimeTurnContext,
  stripRuntimeTurnContext,
  trimTrailingAssistantMessages,
} from "@/chat/pi/transcript";
import {
  historyItemFromPiMessage,
  piMessageFromHistoryItem,
} from "@/core/history/items";
import {
  COMPACTION_SUMMARY_PREFIX,
  isCompactionSummaryText,
} from "@/chat/services/context-compaction-marker";
import {
  CAPABILITY_SECTION_TAG,
  REQUEST_CONTEXT_SECTION_TAG,
  SESSION_CONTEXT_SECTION_TAG,
  TURN_CONTEXT_TAG,
} from "@/chat/turn-context-tag";
import {
  findVisibleAgentsInstructions,
  renderAgentsInstructions,
} from "@/chat/repository-instructions";
import { appendPluginCompactionContext } from "@/chat/plugins/compaction-context";
import { historyItemProvenance } from "@/chat/pi/thread-events";
import {
  estimateHistoryTokens,
  estimateReplacementTokens,
  measuredReplacementTokens,
} from "@/chat/services/context-compaction-tokens";
import {
  withCompactionSpan,
  type CompactionMode,
} from "@/chat/services/context-compaction-telemetry";

const RETAINED_USER_MESSAGE_TOKENS = 20_000;

export interface ActiveContextCompactionArgs {
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">;
  appendedLater?: PiMessage[] | undefined;
  threadId: string;
  modelId: string;
  contextWindowTokens: number;
  onCompactionStart?: () => void | Promise<void>;
  pendingMessages?:
    | Array<{
        message: PiMessage;
        provenance: ThreadMessageProvenance;
      }>
    | undefined;
  piMessages: PiMessage[];
  mode: CompactionMode;
  requestOverheadTokens?: number;
  runtimeContextMessages?: PiMessage[];
  signal?: AbortSignal | undefined;
  isTurnMessage?:
    | ((messages: readonly PiMessage[], index: number) => boolean)
    | undefined;
}

export class ContextInputLimitExceededError extends Error {
  readonly estimatedTokens: number;
  readonly inputLimitTokens: number;

  constructor(estimatedTokens: number, inputLimitTokens: number) {
    super(
      `Agent context is ${estimatedTokens} estimated input tokens, above the ${inputLimitTokens} token limit`,
    );
    this.estimatedTokens = estimatedTokens;
    this.inputLimitTokens = inputLimitTokens;
    this.name = "ContextInputLimitExceededError";
  }
}

function textPart(value: unknown): string | undefined {
  if (
    value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "text" &&
    typeof (value as { text?: unknown }).text === "string"
  ) {
    return (value as { text: string }).text;
  }
  return undefined;
}

function messageText(message: PiMessage): string {
  const content = (message as { content?: unknown }).content;
  const unwrapTask = (message as { role?: unknown }).role === "user";
  const displayText = (text: string) =>
    unwrapTask ? (unwrapCurrentInstruction(text) ?? text) : text;

  if (!Array.isArray(content)) {
    return typeof content === "string" ? displayText(content) : "";
  }
  return content
    .map(textPart)
    .filter((text): text is string => Boolean(text))
    .map(displayText)
    .join("\n")
    .trim();
}

function sanitizeText(text: string): string {
  return text
    .replace(
      // oxlint-disable-next-line junior/no-prompt-tag-matching
      /<data_base64>[\s\S]*?<\/data_base64>/g,
      // oxlint-disable-next-line junior/no-hand-built-prompt-tags
      "<data_base64>[omitted]</data_base64>",
    )
    .replace(
      /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
      "[image data omitted]",
    )
    .replaceAll("\u0000", " ")
    .trim();
}

function truncateToTokenBudget(text: string, maxTokens: number): string {
  const maxChars = Math.max(0, textCharsForTokens(maxTokens));
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function isCompactionSummary(text: string): boolean {
  return isCompactionSummaryText(text);
}

function isPayloadHeavy(text: string): boolean {
  // oxlint-disable-next-line junior/no-prompt-tag-matching -- provider payload, as in sanitizeText
  return /<data_base64>[\s\S]*?<\/data_base64>|data:image\/[a-z0-9.+-]+;base64,/i.test(
    text,
  );
}

export function userMessage(text: string): PiMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  };
}

function userMessageContent(message: PiMessage): unknown[] {
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? content : [];
}

function hasTurnBootstrap(message: PiMessage): boolean {
  return userMessageContent(message).some((part) =>
    isTurnContextText(textPart(part)),
  );
}

function isSessionTurnContext(text: string | undefined): text is string {
  return (
    isTurnContextText(text) &&
    findTag(text, SESSION_CONTEXT_SECTION_TAG) !== undefined
  );
}

function isTurnContextText(text: string | undefined): text is string {
  return text !== undefined && startsWithTag(text, [TURN_CONTEXT_TAG]);
}

function withoutRequestContext(text: string): string {
  return stripTags(text, Object.values(REQUEST_CONTEXT_SECTION_TAG));
}

function withoutCapabilitySections(content: unknown[]): unknown[] {
  return content.map((part) => {
    const text = textPart(part);
    return isTurnContextText(text)
      ? {
          ...(part as object),
          text: stripTags(text, Object.values(CAPABILITY_SECTION_TAG)),
        }
      : part;
  });
}

function latestSessionContext(messages: PiMessage[]): PiMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const text = userMessageContent(message)
      .map(textPart)
      .find(isSessionTurnContext);
    if (text) {
      return {
        ...message,
        content: [{ type: "text", text: withoutRequestContext(text) }],
      };
    }
  }
  return undefined;
}

function effectiveRuntimeContext(messages: PiMessage[]): {
  content: unknown[];
  timestamp: number;
} {
  let latestBootstrapIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (hasTurnBootstrap(messages[index]!)) {
      latestBootstrapIndex = index;
      break;
    }
  }
  const effectiveMessages =
    latestBootstrapIndex < 0 ? messages : messages.slice(latestBootstrapIndex);
  return runtimeContextContent(effectiveMessages, effectiveMessages);
}

function runtimeContextContent(
  messages: PiMessage[],
  agentsMessages: PiMessage[],
): {
  content: unknown[];
  timestamp: number;
} {
  const allContent = messages.flatMap(userMessageContent);
  const firstAgentsIndex = allContent.findIndex(
    (part) => textPart(part)?.startsWith("# AGENTS.md instructions") === true,
  );
  const content = withoutCapabilitySections(
    allContent.filter(
      (part) => textPart(part)?.startsWith("# AGENTS.md instructions") !== true,
    ),
  );
  const visibleAgents = findVisibleAgentsInstructions(agentsMessages);
  if (visibleAgents?.active === true) {
    const insertionIndex =
      firstAgentsIndex < 0
        ? content.length
        : Math.min(firstAgentsIndex, content.length);
    content.splice(insertionIndex, 0, {
      type: "text",
      text: renderAgentsInstructions({
        directory: visibleAgents.directory,
        text: visibleAgents.text,
      }),
    });
  }
  const latestTimestamp = (
    messages.at(-1) as { timestamp?: unknown } | undefined
  )?.timestamp;
  return {
    content,
    timestamp:
      typeof latestTimestamp === "number" ? latestTimestamp : Date.now(),
  };
}

function toRuntimeContextMessage(
  runtimeContext: { content: unknown[]; timestamp: number },
  timestamp?: number,
): PiMessage | undefined {
  if (runtimeContext.content.length === 0) {
    return undefined;
  }
  return {
    role: "user",
    content: runtimeContext.content,
    timestamp: timestamp ?? runtimeContext.timestamp,
  } as PiMessage;
}

function runtimeContextMessage(
  messages: PiMessage[],
  timestamp?: number,
): PiMessage | undefined {
  return toRuntimeContextMessage(effectiveRuntimeContext(messages), timestamp);
}

function turnRuntimeContextMessage(
  messages: PiMessage[],
  isTurnMessage:
    | ((messages: readonly PiMessage[], index: number) => boolean)
    | undefined,
  timestamp?: number,
): PiMessage | undefined {
  if (!isTurnMessage) {
    return runtimeContextMessage(retainRuntimeTurnContext(messages), timestamp);
  }
  const earlierContext = retainRuntimeTurnContext(
    messages.filter((_, index) => !isTurnMessage(messages, index)),
  );
  const turnContext = retainRuntimeTurnContext(
    messages.filter((_, index) => isTurnMessage(messages, index)),
  );
  const sessionContext = turnContext.some((message) =>
    userMessageContent(message).map(textPart).some(isSessionTurnContext),
  )
    ? undefined
    : latestSessionContext(earlierContext);
  return toRuntimeContextMessage(
    runtimeContextContent(
      sessionContext ? [sessionContext, ...turnContext] : turnContext,
      [...earlierContext, ...turnContext],
    ),
    timestamp,
  );
}

export function summarizedRuntimeContextMessage(
  summarized: PiMessage[],
  kept: PiMessage[],
): PiMessage | undefined {
  const earlierContext = retainRuntimeTurnContext(summarized);
  const keptContext = retainRuntimeTurnContext(kept);
  const sessionContext = keptContext.some((message) =>
    userMessageContent(message).map(textPart).some(isSessionTurnContext),
  )
    ? undefined
    : latestSessionContext(earlierContext);
  return toRuntimeContextMessage(
    runtimeContextContent(
      sessionContext ? [sessionContext] : [],
      findVisibleAgentsInstructions(kept) ? [] : earlierContext,
    ),
  );
}

interface RetainedUserMessage {
  message: PiMessage;
  sourceIndex: number;
}

export function selectRetainedUserMessageEntries(
  messages: PiMessage[],
  maxTokens = RETAINED_USER_MESSAGE_TOKENS,
): RetainedUserMessage[] {
  const selected: RetainedUserMessage[] = [];
  let remaining = maxTokens;

  for (
    let sourceIndex = messages.length - 1;
    sourceIndex >= 0;
    sourceIndex -= 1
  ) {
    if (isStandaloneRuntimeContextMessage(messages, sourceIndex)) {
      continue;
    }
    const stripped = stripRuntimeTurnContext([messages[sourceIndex]!]);
    const message = stripped[0];
    if (
      !message ||
      (message as { role?: unknown }).role !== "user" ||
      remaining <= 0
    ) {
      continue;
    }

    const text = sanitizeText(messageText(message));
    if (!text || isCompactionSummary(text) || isPayloadHeavy(text)) {
      continue;
    }

    const tokens = estimateTextTokens(text);
    if (tokens <= remaining) {
      selected.push({ message: userMessage(text), sourceIndex });
      remaining -= tokens;
      continue;
    }

    const truncated = truncateToTokenBudget(text, remaining);
    if (truncated) {
      selected.push({ message: userMessage(truncated), sourceIndex });
    }
    break;
  }

  return selected.reverse();
}

export function selectRetainedUserMessages(
  messages: PiMessage[],
  maxTokens = RETAINED_USER_MESSAGE_TOKENS,
): PiMessage[] {
  return selectRetainedUserMessageEntries(messages, maxTokens).map(
    (entry) => entry.message,
  );
}

function retainedMessageKey(message: PiMessage): string {
  const { role, timestamp } = message as {
    role?: unknown;
    timestamp?: unknown;
  };
  return `${String(role)}:${String(timestamp)}:${messageText(message)}`;
}

async function loadRetainedUserMessages(
  args: ActiveContextCompactionArgs,
  pendingMessages: PiMessage[],
) {
  const projection = await loadThreadProjection(args.app, {
    threadId: args.threadId,
  });
  const pendingKeys = new Set(pendingMessages.map(retainedMessageKey));
  let pendingStart = projection.messages.findIndex((message) =>
    pendingKeys.has(retainedMessageKey(message)),
  );
  if (
    pendingStart > 0 &&
    isStandaloneRuntimeContextMessage(projection.messages, pendingStart - 1)
  ) {
    pendingStart -= 1;
  }
  const history =
    pendingStart === -1
      ? projection.messages
      : projection.messages.slice(0, pendingStart);
  return selectRetainedUserMessageEntries(
    trimTrailingAssistantMessages(history),
  ).map((entry) => {
    const provenance = projection.provenance[entry.sourceIndex];
    if (!provenance) {
      throw new Error("retained message provenance is missing");
    }
    return {
      message: entry.message,
      provenance,
      sourceEventSeq: projection.seqs[entry.sourceIndex],
    };
  });
}

const COMPACTION_READ_BACK_NOTE =
  "The summary replaced earlier messages and tool results and leaves out most of their details. Before you call a detail unknown or ask for it, search for it with a searchThreadEvents query, then read the full text with readThreadEvent.";

export function renderCompactionSummary(summary: string): string {
  return [
    COMPACTION_SUMMARY_PREFIX,
    renderThreadContext([escapeTagTextAndQuotes(summary)]),
    COMPACTION_READ_BACK_NOTE,
  ].join("\n");
}

async function loadLastInstruction(
  app: Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "coreRegistrations">,
  threadId: string,
) {
  const event = await app.stores.events.loadLatestInstruction(threadId);
  if (!event) return undefined;
  if (event.data.type === "user_message") {
    const provenance = historyItemProvenance(event.data);
    if (provenance.authority !== "instruction") return undefined;
    return {
      message: piMessageFromHistoryItem(event.data),
      provenance,
      sourceEventSeq: event.seq,
    };
  }
  return undefined;
}

type CompactionSource =
  | {
      estimatedTokens: number;
      messages: PiMessage[];
    }
  | {
      reason: "missing_context";
    };

function loadCompactionSource(
  args: ActiveContextCompactionArgs,
): CompactionSource {
  const messages = [
    ...args.piMessages,
    ...(args.pendingMessages ?? []).map((entry) => entry.message),
  ];
  if (messages.length > 0) {
    return { estimatedTokens: estimateSourceTokens(args), messages };
  }
  return { reason: "missing_context" };
}

export function estimateSourceTokens(
  args: Pick<
    ActiveContextCompactionArgs,
    | "appendedLater"
    | "modelId"
    | "pendingMessages"
    | "piMessages"
    | "requestOverheadTokens"
  >,
) {
  const pending = (args.pendingMessages ?? []).map((entry) => entry.message);
  const later = [...pending, ...(args.appendedLater ?? [])];
  return estimateHistoryTokens(
    [...args.piMessages, ...later],
    args.modelId,
    args.requestOverheadTokens,
  );
}

export async function compactActiveContextIfNeeded(
  args: ActiveContextCompactionArgs,
  summarize: (
    messages: PiMessage[],
    signal?: AbortSignal,
  ) => Promise<ContextSummary>,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const source = loadCompactionSource(args);
  if ("reason" in source) {
    return { compacted: false, reason: source.reason };
  }
  const budget = getModelContextBudget(args.modelId, args.contextWindowTokens);
  const triggerTokens = calculateContextCompactionTriggerTokens(budget);
  if (source.estimatedTokens <= triggerTokens) {
    return { compacted: false, reason: "below_threshold" };
  }
  return await withCompactionSpan(args.mode, "summary", async () => {
    const plan = await planActiveCompaction(args, summarize, source, budget);
    if (!("replacement" in plan)) return plan;
    args.signal?.throwIfAborted();
    const result = await write(args.app, args.threadId, plan, "summary");
    if (result.compacted) {
      const { details } = plan.replacement.data;
      setSpanAttributes({
        "app.compaction.outcome": "compacted",
        "app.compaction.input_messages": details.inputMessageCount,
        "app.compaction.retained_messages": details.retainedMessageCount,
        "app.compaction.summary_chars": details.summaryChars,
        "app.compaction.input.estimate": details.estimatedInputTokens,
        "app.compaction.replacement.estimate": details.replacementInputTokens,
        "app.compaction.input_limit": details.inputLimitTokens,
        "app.compaction.threshold": details.triggerTokens,
      });
    }
    return result;
  });
}

async function planActiveCompaction(
  args: ActiveContextCompactionArgs,
  summarize: (
    messages: PiMessage[],
    signal?: AbortSignal,
  ) => Promise<ContextSummary>,
  source: { estimatedTokens: number; messages: PiMessage[] },
  budget: ModelContextBudget,
): Promise<CompactionPlan | CompactContextResult> {
  const appendedLater = args.appendedLater ?? [];
  const pendingMessages = args.pendingMessages ?? [];
  const retainUserMessages =
    args.mode === "blocking" && pendingMessages.length > 0;
  const triggerTokens = calculateContextCompactionTriggerTokens(budget);
  const inputLimitTokens = calculateContextInputLimitTokens(budget);
  const skip = (
    reason: "last_over_threshold" | "over_input_limit" | "over_target",
  ) => {
    setSpanAttributes({
      "app.compaction.outcome": "skipped",
      "app.compaction.skip_reason": reason,
      "app.compaction.input.estimate": source.estimatedTokens,
      "app.compaction.threshold": triggerTokens,
    });
    return {
      compacted: false,
      reason: reason === "over_input_limit" ? reason : "over_target",
    } as const;
  };
  const belowInputLimit = source.estimatedTokens < inputLimitTokens;
  const measuredTokens = measuredReplacementTokens(source.messages);
  if (
    belowInputLimit &&
    measuredTokens !== undefined &&
    measuredTokens > triggerTokens
  ) {
    return skip("last_over_threshold");
  }

  const pending = pendingMessages.map((entry) => entry.message);
  const retainedInstruction =
    pendingMessages.length === 0 && !retainUserMessages
      ? await loadLastInstruction(args.app, args.threadId)
      : undefined;
  const instructionTimestamp = (
    (retainedInstruction?.message ?? pending[0]) as
      | { timestamp?: unknown }
      | undefined
  )?.timestamp;
  const contextMessage = turnRuntimeContextMessage(
    args.runtimeContextMessages ?? args.piMessages,
    args.isTurnMessage,
    typeof instructionTimestamp === "number" ? instructionTimestamp : undefined,
  );
  const contextEntries = contextMessage
    ? [{ message: contextMessage, provenance: contextProvenance }]
    : [];
  const instructionEntries = retainedInstruction ? [retainedInstruction] : [];
  const retainedUserMessages = retainUserMessages
    ? await loadRetainedUserMessages(args, pending)
    : [];
  const systemMessage = foldSystemMessages(args.piMessages);
  const systemEntries = systemMessage
    ? [{ message: systemMessage, provenance: contextProvenance }]
    : [];
  const keptTokens = estimateReplacementTokens(
    [
      ...retainedUserMessages,
      ...contextEntries,
      ...instructionEntries,
      ...systemEntries,
    ]
      .map((entry) => entry.message)
      .concat(pending, appendedLater),
    args.modelId,
    args.requestOverheadTokens,
  );
  if (
    belowInputLimit &&
    keptTokens > calculateContextCompactionTargetTokens(triggerTokens)
  ) {
    return skip("over_target");
  }
  if (keptTokens >= inputLimitTokens) {
    return skip("over_input_limit");
  }

  await args.onCompactionStart?.();
  let summary: string;
  let costUsd: number | undefined;
  try {
    ({ summary, costUsd } = await summarize(args.piMessages, args.signal));
  } catch (error) {
    if (source.estimatedTokens >= inputLimitTokens) {
      throw new ContextInputLimitExceededError(
        source.estimatedTokens,
        inputLimitTokens,
      );
    }
    logWarn("context_compaction.active.summary.failed", {
      "app.context_input_limit_tokens": inputLimitTokens,
      "app.context_tokens_estimated": source.estimatedTokens,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    setSpanAttributes({ "app.compaction.outcome": "summary_failed" });
    return { compacted: false, reason: "summary_failed" };
  }

  const summaryEntry = {
    message: userMessage(
      await appendPluginCompactionContext(
        args.app,
        renderCompactionSummary(summary),
        args.threadId,
      ),
    ),
    provenance: contextProvenance,
  };
  const replacement: Array<{
    message: PiMessage;
    provenance: ThreadMessageProvenance;
    sourceEventSeq?: number;
  }> = retainUserMessages
    ? [
        ...retainedUserMessages,
        summaryEntry,
        ...systemEntries,
        ...contextEntries,
      ]
    : [
        ...contextEntries,
        ...instructionEntries,
        summaryEntry,
        ...systemEntries,
      ];
  const retainedMessageCount =
    retainedUserMessages.length +
    instructionEntries.length +
    pendingMessages.length;
  const messages = replacement.map((entry) => entry.message);
  const replacementInputTokens = estimateReplacementTokens(
    [...messages, ...pending, ...appendedLater],
    args.modelId,
    args.requestOverheadTokens,
  );
  if (replacementInputTokens >= inputLimitTokens) {
    throw new ContextInputLimitExceededError(
      replacementInputTokens,
      inputLimitTokens,
    );
  }
  return {
    entries: replacement,
    replacement: {
      createdAtMs: Date.now(),
      data: {
        type: "compaction",
        modelId: args.modelId,
        details: {
          reason: "capacity",
          estimatedInputTokens: source.estimatedTokens,
          replacementInputTokens,
          triggerTokens,
          inputLimitTokens,
          inputMessageCount: source.messages.length,
          retainedMessageCount,
          summaryChars: summary.length,
        },
        ...(costUsd === undefined ? undefined : { costUsd }),
        summary,
        replacementHistory: replacement.map((entry) => ({
          item: historyItemFromPiMessage(entry.message, entry.provenance),
          ...(entry.sourceEventSeq === undefined
            ? undefined
            : { sourceEventSeq: entry.sourceEventSeq }),
        })),
      },
    },
  };
}
