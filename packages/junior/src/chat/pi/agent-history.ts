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
import type { PiMessage } from "@/core/model/pi-messages";
import { foldLeadingSystemMessages } from "@/core/prompt/system-messages";

export type AgentRequestStreamFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

function isSystemMessage(message: PiMessage | undefined): boolean {
  return (message as { role?: unknown } | undefined)?.role === "system";
}

export function readAgentHistory<T extends PiMessage>(
  messages: readonly T[],
): T[] {
  return isSystemMessage(messages[0]) ? messages.slice(1) : [...messages];
}

export function writeAgentHistory(
  current: readonly PiMessage[],
  history: readonly PiMessage[],
): PiMessage[] {
  const leading = current[0];
  return leading && isSystemMessage(leading)
    ? [leading, ...history]
    : [...history];
}

export function foldSystemMessages(
  history: readonly PiMessage[],
): PiMessage | undefined {
  const current = getCurrentSystemMessage(history);
  if (!current) return undefined;
  const { toolsAdded: _, ...folded } = current;
  return folded.content || folded.sections ? folded : undefined;
}

export function systemSectionsUpdate(
  history: readonly PiMessage[],
  sections: Record<string, string | null>,
  timestamp: number,
  base: Record<string, string> = {},
): SystemMessage | undefined {
  const current: Record<string, string | null> = { ...base };
  for (const message of history) {
    if ("role" in message && message.role === "system") {
      Object.assign(current, message.sections);
    }
  }
  const changed = Object.entries(sections).filter(
    ([name, value]) => (current[name] ?? null) !== value,
  );
  return changed.length > 0
    ? {
        role: "system",
        content: "",
        sections: Object.fromEntries(changed),
        timestamp,
      }
    : undefined;
}

export function withAgentRequest(
  base: AgentRequestStreamFn,
  request: { systemPrompt: string; tools: AgentTool[] },
): StreamFn {
  return (model, context, options) =>
    base(
      model,
      {
        ...foldLeadingSystemMessages(
          request.systemPrompt,
          readAgentHistory(context.messages),
        ),
        tools: request.tools,
      },
      options,
    );
}
