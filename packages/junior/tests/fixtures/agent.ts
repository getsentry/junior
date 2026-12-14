import { type AppContext } from "@/app/context";
import type { Context, Message } from "@earendil-works/pi-ai";
import { vi } from "vitest";
import type { ConfigInput } from "@/config";
import type { ThreadEvent } from "@/threads/history";
import { loadThreadProjection } from "@/threads/projection";
import type { PiMessage } from "@/core/model/pi-messages";
import { createThreadWebHarness } from "./thread";
import { useConfig } from "./config";
import { createModelStream } from "./model-stream";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

type ModelInput = Pick<Context, "systemPrompt"> & { messages: Message[] };

type AgentFixture = {
  agentHistory(): Promise<PiMessage[]>;
  conversationId(): string;
  historyEvents(): Promise<ThreadEvent[]>;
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
  const thread = await createThreadWebHarness(app, model);
  let threadId = options.conversationId;
  let turn = 0;

  const agent: AgentFixture = {
    async agentHistory() {
      if (!threadId) throw new Error("No conversation to inspect");
      return (await loadThreadProjection(app, { conversationId: threadId }))
        .messages;
    },
    conversationId() {
      if (!threadId) throw new Error("No conversation to inspect");
      return threadId;
    },
    async historyEvents() {
      if (!threadId) throw new Error("No conversation to inspect");
      return await app.stores.events.loadHistory(threadId);
    },
    async run(prompt) {
      turn += 1;
      // TODO(dcramer): Remove this web start/continue choice when the shared
      // Conversation fixture can run consecutive prompts directly.
      if (threadId) {
        await thread.continue({
          conversationId: threadId,
          idempotencyKey: `turn-${turn}`,
          message: prompt,
        });
      } else {
        const started = await thread.start({
          idempotencyKey: `turn-${turn}`,
          message: prompt,
        });
        threadId = started.conversationId;
      }
      await thread.drain();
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
