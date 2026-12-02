/**
 * Junior history inside a Pi agent's message list.
 *
 * Pi keeps the system prompt and tool declarations in `role: "system"`
 * messages in `agent.state.messages`. The Agent puts the leading one there
 * from `initialState`. Junior sends the kept request prefix instead, so the
 * leading system message is never saved. A later system message is history:
 * Junior saves it and sends it again unchanged, because a changed or removed
 * one breaks the provider cache.
 *
 * - Read with `readAgentHistory`. It drops the leading system message.
 * - Write with `writeAgentHistory`.
 * - Fold with `foldSystemMessages` when a history replacement drops them.
 * - Change sections and tools with `requestPrefixUpdate`.
 * - Build the request with `agentRequestContext`.
 */
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  getCurrentSystemMessage,
  getToolStateChanges,
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type SystemMessage,
  type Tool,
} from "@earendil-works/pi-ai/compat";
import type { PiMessage } from "@/chat/pi/messages";
import {
  foldLeadingSystemMessages,
  prefixSystemMessage,
  type RequestPrefix,
} from "@/core/prompt/system-messages";

/**
 * A stream function that takes Junior's request: its system prompt, tools,
 * and history as a pi-ai `Context`. Pi's `StreamFn` takes Pi's transcript
 * instead. Everything below `withAgentRequest` uses this type, and pi-ai's
 * `streamSimple` turns the Context into the provider request.
 */
export type AgentRequestStreamFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

function isSystemMessage(message: PiMessage | undefined): boolean {
  return (message as { role?: unknown } | undefined)?.role === "system";
}

/** Return Junior history: Pi's messages without its leading system message. */
export function readAgentHistory<T extends PiMessage>(
  messages: readonly T[],
): T[] {
  return isSystemMessage(messages[0]) ? messages.slice(1) : [...messages];
}

/**
 * Return the message list that replaces `current` with `history`. The leading
 * system message of `current` stays first. `history` is Junior history, so
 * each system message in it is a saved later one and stays in place.
 */
export function writeAgentHistory(
  current: readonly PiMessage[],
  history: readonly PiMessage[],
): PiMessage[] {
  const leading = current[0];
  return leading && isSystemMessage(leading)
    ? [leading, ...history]
    : [...history];
}

/**
 * Fold the system messages of Junior history into one system message with
 * their current content and sections, or none when they hold neither. A
 * history replacement that drops them keeps it, so the model keeps the
 * latest sections. Tool changes are not kept: after a replacement, the
 * Conversation keeps a new request prefix with the current tools.
 */
export function foldSystemMessages(
  history: readonly PiMessage[],
): PiMessage | undefined {
  const current = getCurrentSystemMessage(history);
  if (!current) return undefined;
  const { toolsAdded: _, ...folded } = current;
  return folded.content || folded.sections ? folded : undefined;
}

/**
 * Return a system message that changes `prefix` with the system messages of
 * Junior history into `current`, or none when they match. It sets each
 * section that differs, removes each section that `current` does not have,
 * and adds or removes each tool that differs. A null section in `current`
 * means it has none.
 */
export function requestPrefixUpdate(
  prefix: RequestPrefix,
  history: readonly PiMessage[],
  current: { sections: Record<string, string | null>; tools: Tool[] },
  timestamp: number,
): SystemMessage | undefined {
  const state = getCurrentSystemMessage([
    prefixSystemMessage(prefix),
    ...history,
  ])!;
  const sections = state.sections ?? {};
  const changed = [
    ...Object.entries(current.sections).filter(
      ([name, value]) => (sections[name] ?? null) !== value,
    ),
    ...Object.keys(sections)
      .filter((name) => !(name in current.sections))
      .map((name) => [name, null] as const),
  ];
  const { toolsAdded, toolsRemoved } = getToolStateChanges(
    state.toolsAdded ?? [],
    current.tools,
  );
  if (
    changed.length === 0 &&
    toolsAdded.length === 0 &&
    toolsRemoved.length === 0
  ) {
    return undefined;
  }
  return {
    role: "system",
    content: "",
    ...(changed.length > 0
      ? { sections: Object.fromEntries(changed) }
      : undefined),
    ...(toolsAdded.length > 0 ? { toolsAdded } : undefined),
    ...(toolsRemoved.length > 0 ? { toolsRemoved } : undefined),
    timestamp,
  };
}

/** Return whether a model takes system messages after the first message. */
export function takesLaterSystemMessages(
  model: Pick<Model<Api>, "compat">,
): boolean {
  const { compat } = model;
  return (
    compat !== undefined &&
    "supportsMidConvoSystemMessages" in compat &&
    compat.supportsMidConvoSystemMessages === true
  );
}

/**
 * Return whether a model takes tool changes in later system messages, so a
 * changed tool keeps the cached prefix.
 */
export function takesLaterToolChanges(
  model: Pick<Model<Api>, "compat">,
): boolean {
  const { compat } = model;
  return (
    takesLaterSystemMessages(model) &&
    compat !== undefined &&
    "supportsMidConvoToolChanges" in compat &&
    compat.supportsMidConvoToolChanges === true
  );
}

/**
 * Return the request context for a request prefix and Junior history. A
 * model that takes no later system messages gets all of them folded into
 * the prefix: Pi would add their sections to the prompt text again, not
 * replace them by name.
 */
export function agentRequestContext(
  model: Pick<Model<Api>, "compat">,
  prefix: RequestPrefix,
  history: readonly PiMessage[],
): Context {
  return foldLeadingSystemMessages(prefix, history, {
    all: !takesLaterSystemMessages(model),
  });
}

/**
 * Give the stream path the request prefix that the Conversation keeps, with
 * Junior history as the messages. The traced stream and cache warming then
 * read the same request on every Pi version, with saved system messages in
 * place. `prefix` is read on each request, because a history replacement
 * changes it.
 */
export function withAgentRequest(
  base: AgentRequestStreamFn,
  prefix: () => RequestPrefix,
): StreamFn {
  return (model, context, options) =>
    base(
      model,
      agentRequestContext(model, prefix(), readAgentHistory(context.messages)),
      options,
    );
}
