import { AsyncLocalStorage } from "node:async_hooks";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import {
  getCurrentThreadPrivacy,
  toCanonicalInputMessage,
  toCanonicalOutputMessage,
  toGenAiMessagesTraceAttributes,
} from "@/chat/thread-privacy";
import {
  extractGenAiUsageAttributes,
  normalizeGenAiFinishReason,
  serializeGenAiAttribute,
  type SetSpanAttributes,
} from "@/chat/logging";

type StepModelCalls = {
  input?: Record<string, unknown>;
  replies: AssistantMessage[];
};

const stepModelCalls = new AsyncLocalStorage<StepModelCalls>();

export async function withStepModelCalls<T>(
  set: SetSpanAttributes,
  run: () => Promise<T>,
): Promise<T> {
  const calls: StepModelCalls = { replies: [] };
  try {
    return await stepModelCalls.run(calls, run);
  } finally {
    set(stepAgentAttributes(calls));
  }
}

export function noteStepModelRequest(
  context: Pick<Context, "systemPrompt" | "messages">,
): void {
  const calls = stepModelCalls.getStore();
  if (!calls || calls.input) {
    return;
  }
  const { systemPrompt, messages } = context;
  const lastReply = messages
    .map((message) => message.role)
    .lastIndexOf("assistant");
  const input = messages.slice(lastReply + 1);
  const system = systemPrompt
    ? [{ role: "system", content: systemPrompt }]
    : [];
  calls.input = {
    ...toGenAiMessagesTraceAttributes("gen_ai.input", [...system, ...input]),
    ...(getCurrentThreadPrivacy() === "public"
      ? {
          "gen_ai.input.messages": serializeGenAiAttribute([
            ...system.map(({ content }) => ({
              role: "system",
              parts: [{ type: "text", content }],
            })),
            ...input.map(toCanonicalInputMessage),
          ]),
        }
      : undefined),
  };
}

export function noteStepModelReply(message: AssistantMessage): void {
  stepModelCalls.getStore()?.replies.push(message);
}

function stepAgentAttributes({
  input,
  replies,
}: StepModelCalls): Record<string, unknown> {
  const last = replies.at(-1);
  return {
    ...input,
    ...toGenAiMessagesTraceAttributes("gen_ai.output", replies),
    ...(getCurrentThreadPrivacy() === "public" && replies.length > 0
      ? {
          "gen_ai.output.messages": serializeGenAiAttribute(
            replies.map(toCanonicalOutputMessage),
          ),
        }
      : undefined),
    ...(last
      ? {
          "gen_ai.response.finish_reasons": [
            normalizeGenAiFinishReason(last.stopReason),
          ],
        }
      : undefined),
    ...extractGenAiUsageAttributes(...replies),
  };
}
