import type { PiMessage } from "@/chat/pi/messages";
import type { AssistantStatusSpec } from "@/chat/slack/assistant-thread/status-render";
import { toolInvocation } from "@/chat/tool-support/catalog-tool-call";

/** Convert a `reportProgress` tool payload into assistant status text. */
export function buildReportedProgressStatus(
  input: unknown,
): AssistantStatusSpec | undefined {
  if (!input || typeof input !== "object" || !("message" in input)) {
    return undefined;
  }

  const { message } = input;
  if (typeof message !== "string") {
    return undefined;
  }

  const text = message.trim();
  if (!text) {
    return undefined;
  }

  return { text };
}

/**
 * Recover the latest progress status from a resumable Pi transcript: the
 * last `reportProgress` call, direct or through `executeTool`, that ran and
 * has a result. A call that a wait skipped, or that has not run, shows none.
 */
export function latestProgressStatus(
  messages: readonly PiMessage[],
): AssistantStatusSpec | undefined {
  const ran = new Set(
    messages.flatMap((message) =>
      message.role === "toolResult" && !message.isError
        ? [message.toolCallId]
        : [],
    ),
  );
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant") continue;
    for (const part of [...message.content].reverse()) {
      if (part.type !== "toolCall" || !ran.has(part.id)) continue;
      const { toolName, params } = toolInvocation(part.name, part.arguments);
      const status =
        toolName === "reportProgress"
          ? buildReportedProgressStatus(params)
          : undefined;
      if (status) return status;
    }
  }
  return undefined;
}
