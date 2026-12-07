import { type AppContext } from "@/app/context";
import type { Context, Message } from "@earendil-works/pi-ai";
import { vi } from "vitest";
import type { ConfigInput } from "@/config";
import type { ConversationEvent } from "@/chat/conversations/history";
import { loadConversationProjection } from "@/chat/conversations/projection";
import type { PiMessage } from "@/core/model/pi-messages";
import { createConversationWebHarness } from "./conversation";
import { useConfig } from "./config";
import { createModelStream } from "./model-stream";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

type ModelInput = Pick<Context, "systemPrompt"> & { messages: Message[] };

type AgentFixture = {
  agentHistory(): Promise<PiMessage[]>;
  conversationId(): string;
  historyEvents(): Promise<ConversationEvent[]>;
  run(prompt: string): Promise<void>;
  snapshot(): ModelInput;
};

type PreviousTurn = {
  prompt: string;
  response: string;
};

type AgentFixtureOptions = {
  botConfig?: ConfigInput["bot"];
  previousTurns?: PreviousTurn[];
  responses?: string[];
  modelStream?: AgentRequestStreamFn;
  /** Send the first prompt to this existing Conversation. */
  conversationId?: string;
};

/**
 * Create an Agent fixture through the production Conversation path.
 *
 * `previousTurns` runs before this function returns. This gives tests durable
 * agent history without bypassing Turn execution or SQL history.
 */
export async function createAgent(
  base: AppContext,
  options: AgentFixtureOptions = {},
): Promise<AgentFixture> {
  const app = options.botConfig
    ? useConfig(base, { bot: options.botConfig })
    : base;
  const previousTurns = options.previousTurns ?? [];
  const responses = [
    ...previousTurns.map((turn) => turn.response),
    ...(options.responses ?? ["First response.", "Second response."]),
  ];
  const model = vi.fn(
    options.modelStream ??
      createModelStream(
        responses.map((text) => ({ type: "text" as const, text })),
      ),
  );
  const conversation = await createConversationWebHarness(app, model);
  let conversationId = options.conversationId;
  let turn = 0;

  const agent: AgentFixture = {
    async agentHistory() {
      if (!conversationId) throw new Error("No conversation to inspect");
      return (await loadConversationProjection(app, { conversationId }))
        .messages;
    },
    conversationId() {
      if (!conversationId) throw new Error("No conversation to inspect");
      return conversationId;
    },
    async historyEvents() {
      if (!conversationId) throw new Error("No conversation to inspect");
      return await app.stores.events.loadHistory(conversationId);
    },
    async run(prompt) {
      turn += 1;
      // TODO(dcramer): Remove this web start/continue choice when the shared
      // Conversation fixture can run consecutive prompts directly.
      if (conversationId) {
        await conversation.continue({
          conversationId,
          idempotencyKey: `turn-${turn}`,
          message: prompt,
        });
      } else {
        const started = await conversation.start({
          idempotencyKey: `turn-${turn}`,
          message: prompt,
        });
        conversationId = started.conversationId;
      }
      await conversation.drain();
    },
    snapshot() {
      const context = model.mock.lastCall?.[1];
      if (!context) throw new Error("No model request to snapshot");
      return {
        systemPrompt: context.systemPrompt,
        messages: structuredClone(context.messages),
      };
    },
  };

  for (const turn of previousTurns) {
    await agent.run(turn.prompt);
  }
  return agent;
}
