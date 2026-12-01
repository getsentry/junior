/**
 * Context compaction.
 *
 * Bounds Pi history for long conversations and commits a history
 * replacement. Capacity compaction gets its summary from the caller, which
 * asks the agent model with the cached request prefix. Mid-turn replacements
 * keep the authored instruction before the summary. Turn-start replacements keep recent user
 * messages, then the summary; the caller adds the instruction. Checkpoints
 * can append fresh runtime context; the next replacement removes it again.
 */
import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  escapeTagTextAndQuotes,
  findTag,
  startsWithTag,
  stripTags,
} from "@sentry/junior-plugin-api";
import { unwrapCurrentInstruction } from "@/chat/current-instruction";
import { findLinkPreviews } from "@/chat/link-previews";
import { renderThreadContext } from "@/chat/input-tags";
import type { PiMessage } from "@/chat/pi/messages";
import { foldSystemMessages } from "@/chat/pi/agent-history";
import type { ContextSummary } from "@/chat/agent/context-summary";
import {
  calculateContextCompactionTargetTokens,
  calculateContextCompactionTriggerTokens,
  calculateContextInputLimitTokens,
  getModelContextBudget,
  type ModelContextBudget,
} from "@/chat/services/context-budget";
import {
  estimateMessagesTokens,
  estimateTextTokens,
  textCharsForTokens,
} from "@/chat/services/token-estimate";
import {
  contextProvenance,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import { getConversationEventStore } from "@/chat/db";
import {
  loadCommittedHistory,
  type CommittedHistory,
  type CompactContextResult,
  type CompactionPlan,
  type CompactionWrite,
} from "@/chat/services/context-compaction-plan";
import { logWarn, setSpanAttributes } from "@/chat/logging";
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
  hasCompactedConversationContext,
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
import {
  withCompactionSpan,
  type CompactionMode,
} from "@/chat/services/context-compaction-telemetry";

const RETAINED_USER_MESSAGE_TOKENS = 20_000;

/** Inputs of a capacity compaction or a prepared-summary swap. */
export interface ActiveContextCompactionArgs {
  /**
   * Messages that the caller adds after the replacement. They count toward
   * the estimates and the target, and the replacement leaves them out.
   */
  appendedLater?: PiMessage[] | undefined;
  /** Loaded from the Conversation's events when unset. */
  committedHistory?: CommittedHistory | undefined;
  conversationId: string;
  modelId: string;
  contextWindowTokens: number;
  onCompactionStart?: () => void | Promise<void>;
  /**
   * The Turn's new messages, such as its instruction or steering. They
   * count toward the estimates and the target, and in `blocking` they keep
   * recent user messages. The plan leaves them out: the caller adds them
   * after the replacement.
   */
  pendingMessages?:
    | Array<{
        message: PiMessage;
        provenance: ConversationMessageProvenance;
      }>
    | undefined;
  piMessages: PiMessage[];
  /**
   * `blocking` runs before the first model request of a Turn. With a new
   * instruction, it keeps recent user messages from committed history before
   * the summary. `active` runs between model calls and keeps only the
   * instruction.
   */
  mode: CompactionMode;
  /**
   * Estimated tokens of the system prompt and tool definitions. Provider
   * usage counts them, so a replacement estimate must count them too.
   */
  requestOverheadTokens?: number;
  runtimeContextMessages?: PiMessage[];
  signal?: AbortSignal | undefined;
  /** True when the runtime context message at `index` belongs to this Turn. */
  isTurnMessage?:
    | ((messages: readonly PiMessage[], index: number) => boolean)
    | undefined;
}

/** Raised when Junior cannot compact history below the active model's hard ceiling. */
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

/** Render Pi message text for retained user-message selection. */
function messageText(message: PiMessage): string {
  const content = (message as { content?: unknown }).content;
  const unwrapTask = (message as { role?: unknown }).role === "user";
  const displayText = (text: string) => {
    if (!unwrapTask) return text;
    const instruction = unwrapCurrentInstruction(text);
    if (instruction === undefined) return text;
    const linkPreviews = findLinkPreviews(text);
    return linkPreviews
      ? [instruction, linkPreviews].filter(Boolean).join("\n\n")
      : instruction;
  };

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
  return (
    text
      // Provider tool output, not a Junior prompt tag: redact its payload.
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
      .trim()
  );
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

/** Build a text-only user message for a replacement history. */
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

/**
 * Remove the sections that only the Turn that received them can use. The
 * summary holds the plugin state that must survive.
 */
function withoutRequestContext(text: string): string {
  return stripTags(text, Object.values(REQUEST_CONTEXT_SECTION_TAG));
}

/**
 * Remove the copies of capability sections that the Turn context of older
 * Turns held. Later system messages hold them now, and compaction folds
 * those.
 */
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

/** Find the latest session context and keep only its session sections. */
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

/**
 * Build the runtime context that the current Turn can use after an in-turn
 * replacement.
 *
 * Request context, such as plugin context and disabled tools, is true only for
 * the Turn that received it. From earlier Turns, keep only the latest session
 * context and AGENTS.md instructions.
 */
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

/**
 * Build the runtime context of summarized history that the kept history
 * does not carry: the latest session context and the AGENTS.md instructions.
 * Request context of earlier Turns is left out.
 */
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

/**
 * Build retained user messages for a compacted Pi replacement history. Each
 * entry keeps the index of its source message.
 */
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
    // Check the pair in place: alone, a context message looks like an ask.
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

/** Build retained user messages for a compacted Pi replacement history. */
export function selectRetainedUserMessages(
  messages: PiMessage[],
  maxTokens = RETAINED_USER_MESSAGE_TOKENS,
): PiMessage[] {
  return selectRetainedUserMessageEntries(messages, maxTokens).map(
    (entry) => entry.message,
  );
}

/** Match a message across a durable commit, which can reorder JSON keys. */
function retainedMessageKey(message: PiMessage): string {
  const { role, timestamp } = message as {
    role?: unknown;
    timestamp?: unknown;
  };
  return `${String(role)}:${String(timestamp)}:${messageText(message)}`;
}

/**
 * Load recent user messages from committed history. Each one keeps its
 * original author and source event.
 */
async function loadRetainedUserMessages(
  args: ActiveContextCompactionArgs,
  pendingMessages: PiMessage[],
) {
  const projection = await loadCommittedHistory(args);
  // The Turn can commit its context and new instruction before compaction.
  // They follow the summary, so leave them and everything after them out of
  // the selection.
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
  "The summary replaced earlier messages and tool results and leaves out most of their details. Before you call a detail unknown or ask for it, search for it with a searchConversationEvents query, then read the full text with readConversationEvent.";

/**
 * Keep generated text inside the existing evidence-only prompt boundary. The
 * last line says where replaced detail stays readable: without it, the model
 * often decides a detail from a compacted tool result is gone, and asks the
 * person for it.
 */
export function renderCompactionSummary(summary: string): string {
  return [
    COMPACTION_SUMMARY_PREFIX,
    renderThreadContext([escapeTagTextAndQuotes(summary)]),
    COMPACTION_READ_BACK_NOTE,
  ].join("\n");
}

function timestampOf(message: PiMessage): number | undefined {
  const { timestamp } = message as { timestamp?: unknown };
  return typeof timestamp === "number" ? timestamp : undefined;
}

/** Find the latest compaction summary in history. */
function latestSummaryIndex(messages: PiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (
      (message as { role?: unknown }).role === "user" &&
      hasCompactedConversationContext([message])
    ) {
      return index;
    }
  }
  return -1;
}

/** Find when the latest compaction summary in history was written. */
function latestSummaryTimestamp(messages: PiMessage[]): number | undefined {
  const index = latestSummaryIndex(messages);
  return index < 0 ? undefined : timestampOf(messages[index]!);
}

/**
 * Read the input size that the provider reported for one model call. Output
 * is left out: it is not part of the request that the call measured.
 */
function measuredInputTokens(message: PiMessage): number | undefined {
  const { role, stopReason, usage } = message as {
    role?: unknown;
    stopReason?: unknown;
    usage?: { input?: number; cacheRead?: number; cacheWrite?: number };
  };
  if (
    role !== "assistant" ||
    !usage ||
    stopReason === "aborted" ||
    stopReason === "error"
  ) {
    return undefined;
  }
  const tokens =
    (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return tokens > 0 ? tokens : undefined;
}

// Pi 1.0 removed `estimateContextTokens` from agent-core. pi-ai's version also
// drops the usage of an assistant message that is stamped before any earlier
// message, such as after clock skew, and then estimates all history by size.
// Junior checks only the case that matters, a newer summary, below.
function lastAssistantUsage(
  messages: PiMessage[],
): { tokens: number; index: number } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (
      message.role !== "assistant" ||
      message.stopReason === "aborted" ||
      message.stopReason === "error" ||
      !message.usage
    ) {
      continue;
    }
    const tokens = calculateContextTokens(message.usage);
    if (tokens > 0) return { tokens, index };
  }
  return undefined;
}

/**
 * Measure provider-visible history without counting host-only message fields.
 *
 * Provider usage counts the request that produced it. A replacement keeps
 * assistant messages that are older than its summary, and their usage counts
 * the history before the replacement. So when the latest usage is older than
 * the latest summary, estimate each message by size.
 */
export function estimateHistoryTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  const usage = lastAssistantUsage(messages);
  const summaryAt = latestSummaryTimestamp(messages);
  const usageAt = usage ? timestampOf(messages[usage.index]!) : undefined;
  if (
    usage &&
    usageAt !== undefined &&
    (summaryAt === undefined || usageAt > summaryAt)
  ) {
    // The usage counts the request up to that call. Estimate the rest by size.
    return (
      usage.tokens +
      estimateMessagesTokens(messages.slice(usage.index + 1), modelId)
    );
  }
  return estimateReplacementTokens(messages, modelId, requestOverheadTokens);
}

/**
 * Read the provider-reported input of the first model call after the latest
 * full compaction. That request held only the summary and the kept context,
 * so another full compaction of the same context cannot get much below it.
 * A swap also keeps agent history from before its summary. A full compaction
 * can still drop that history, so a swap gives no such size.
 */
function measuredReplacementTokens(messages: PiMessage[]): number | undefined {
  const summaryIndex = latestSummaryIndex(messages);
  if (summaryIndex < 0) return undefined;
  const summaryAt = timestampOf(messages[summaryIndex]!);
  if (summaryAt === undefined) return undefined;
  for (const message of messages.slice(summaryIndex + 1)) {
    const timestamp = timestampOf(message);
    if (timestamp === undefined || timestamp <= summaryAt) {
      // A replacement adds only user messages and folded system state.
      const role = (message as { role?: unknown }).role;
      if (role !== "user" && role !== "system") return undefined;
      continue;
    }
    const tokens = measuredInputTokens(message);
    if (tokens !== undefined) return tokens;
  }
  return undefined;
}

/**
 * Estimate a replacement request from each message's own size. A kept
 * assistant message holds provider usage for the whole request before the
 * replacement, so usage is ignored here.
 */
export function estimateReplacementTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  return requestOverheadTokens + estimateMessagesTokens(messages, modelId);
}

async function loadLastInstruction(conversationId: string) {
  const event =
    await getConversationEventStore().loadLatestInstruction(conversationId);
  if (!event) return undefined;
  if (event.data.type === "user_message") {
    if (event.data.provenance.authority !== "instruction") return undefined;
    return {
      message: piMessageFromHistoryItem(event.data),
      provenance: event.data.provenance,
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
    return {
      estimatedTokens: estimateHistoryTokens(
        [...messages, ...(args.appendedLater ?? [])],
        args.modelId,
        args.requestOverheadTokens,
      ),
      messages,
    };
  }
  return { reason: "missing_context" };
}

/**
 * Replace oversized active history at Pi's next-turn boundary before another
 * provider request can observe it.
 *
 * `summarize` gets the history without pending messages. When it fails, the
 * history stays as it is, unless the history is at the input limit. `write`
 * commits the replacement.
 */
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
    const result = await write(args.conversationId, plan, "summary");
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

/**
 * Summarize the history and build its replacement, or say why not. It
 * writes nothing.
 */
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
  // `app.compaction.skip_reason`. `over_target`: the kept context is above
  // the target without a summary. `last_over_threshold`: the first model call
  // after the latest full compaction was above the threshold.
  // `over_input_limit`: the kept context is at the input limit, so no summary
  // fits. The first two compact again at the input limit.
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
  // A summary replaces only agent history. When the kept context alone stays
  // over the threshold, another summary cannot get under it, and the next
  // model call would compact again. Then compact only at the input limit.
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
      ? await loadLastInstruction(args.conversationId)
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
  // At Turn start, earlier asks and the summary come first, then the new
  // Turn's context and instruction, as they would after a normal Turn.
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
  // When the kept context alone is at the input limit, no summary can fit.
  // The model request still runs: the provider decides if it fits.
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
        renderCompactionSummary(summary),
        args.conversationId,
      ),
    ),
    provenance: contextProvenance,
  };
  // The current system state directly follows the summary of the history
  // that held it. A system message must follow a user message. With no
  // assistant message before it, the request folds it into the system
  // prompt.
  const replacement: Array<{
    message: PiMessage;
    provenance: ConversationMessageProvenance;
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
