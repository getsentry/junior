import { type AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import type { AgentRun, SpawnAgentInput } from "@/chat/agent/types";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { slackSpawnInput } from "./child-agents";
import { slackParentRun, type Harness } from "./thread-input";

export function parentRun(turnId = "parent-turn"): AgentRun {
  return slackParentRun({
    credentialContext: {
      actor: { type: "user", userId: slackSpawnInput.actor.userId },
    },
    turnId,
  });
}

export async function spawn(
  app: AppContext,
  harness: Harness,
  toolCallId: string,
  input: Partial<SpawnAgentInput> = {},
  state: StateAdapter = harness.state,
  turnId?: string,
) {
  const { childConversationId } = await bindSpawnAgent(app, parentRun(turnId), {
    maxAgentDepth: app.config.bot.maxAgentDepth,
    conversationStore: harness.conversationStore,
    queue: harness.queue,
    state,
  })!({ task: "Check the deploy.", ...input }, { toolCallId });
  return childConversationId;
}

export async function message(
  app: AppContext,
  harness: Harness,
  to: string,
  toolCallId: string,
  turnId?: string,
) {
  return await bindMessageAgent(app, parentRun(turnId), {
    queue: harness.queue,
    state: harness.state,
  })!({ text: "Check it again.", to }, { toolCallId });
}

export async function mailboxTexts(harness: Harness, threadId: string) {
  return (
    (
      await getThreadWorkState({
        conversationId: threadId,
        state: harness.state,
      })
    )?.messages.map((entry) => entry.input.text) ?? []
  );
}
