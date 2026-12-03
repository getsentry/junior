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
 * - Change sections with `requestPrefixUpdate`.
 * - Build the request with `agentRequestContext`.
 */
import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import {
  getCurrentSystemMessage,
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type SystemMessage,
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
 * latest sections. Junior history holds no tool changes: each request sends
 * the current tools.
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
 * section that differs and removes each section that `current` does not
 * have. A null section in `current` means it has none.
 */
export function requestPrefixUpdate(
  prefix: RequestPrefix,
  history: readonly PiMessage[],
  current: Record<string, string | null>,
  timestamp: number,
): SystemMessage | undefined {
  const state = getCurrentSystemMessage([
    prefixSystemMessage(prefix),
    ...history,
  ])!;
  const sections = state.sections ?? {};
  const changed = [
    ...Object.entries(current).filter(
      ([name, value]) => (sections[name] ?? null) !== value,
    ),
    ...Object.keys(sections)
      .filter((name) => !(name in current))
      .map((name) => [name, null] as const),
  ];
  return changed.length > 0
    ? {
        role: "system",
        content: "",
        sections: Object.fromEntries(changed),
        timestamp,
      }
    : undefined;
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
 * Return the request context for a request prefix, Junior history and the
 * current tools. A model that takes no later system messages gets all of
 * them folded into the prefix: Pi would add their sections to the prompt
 * text again, not replace them by name.
 */
export function agentRequestContext(
  model: Pick<Model<Api>, "compat">,
  request: { prefix: RequestPrefix; tools: Context["tools"] },
  history: readonly PiMessage[],
): Context {
  return {
    ...foldLeadingSystemMessages(request.prefix, history, {
      all: !takesLaterSystemMessages(model),
    }),
    tools: request.tools,
  };
}

/**
 * Give the stream path the request prefix that the Conversation keeps and
 * the current tools, with Junior history as the messages. The traced stream
 * and cache warming then read the same request on every Pi version, with
 * saved system messages in place. `request` is read on each request,
 * because a history replacement changes the prefix.
 */
export function withAgentRequest(
  base: AgentRequestStreamFn,
  request: () => { prefix: RequestPrefix; tools: AgentTool[] },
): StreamFn {
  return (model, context, options) =>
    base(
      model,
      agentRequestContext(model, request(), readAgentHistory(context.messages)),
      options,
    );
}
