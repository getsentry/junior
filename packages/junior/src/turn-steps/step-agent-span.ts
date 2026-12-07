// The model calls of one core step, for its `gen_ai.invoke_agent` span: the
// step's new input, and the output, usage and cost of its replies, as main
// sets them on its agent span (chat/agent/index.ts). The `gen_ai.chat` spans
// of the step note them while it runs. A private Conversation records only
// message metadata, never content.
import { AsyncLocalStorage } from "node:async_hooks";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import {
  getCurrentConversationPrivacy,
  toCanonicalInputMessage,
  toCanonicalOutputMessage,
  toGenAiMessagesTraceAttributes,
} from "@/chat/conversation-privacy";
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

/**
 * Runs a step with a record of its model calls, and sets their attributes
 * with `set` when it ends, also when it throws.
 */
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

/**
 * Notes the input of the step's first model request: the system prompt and
 * the messages after the last reply, as main's agent span has the system
 * prompt and the Turn's new prompt.
 */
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
    ...(getCurrentConversationPrivacy() === "public"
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

/** Notes a reply to one of the step's model requests. */
export function noteStepModelReply(message: AssistantMessage): void {
  stepModelCalls.getStore()?.replies.push(message);
}

// Usage and cost count every reply, also one that a retry dropped, as main
// adds a retry's dropped replies.
function stepAgentAttributes({
  input,
  replies,
}: StepModelCalls): Record<string, unknown> {
  const last = replies.at(-1);
  return {
    ...input,
    ...toGenAiMessagesTraceAttributes("gen_ai.output", replies),
    ...(getCurrentConversationPrivacy() === "public" && replies.length > 0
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
