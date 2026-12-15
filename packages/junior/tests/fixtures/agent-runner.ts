import { createTurnLifecycle } from "@/threads/turn-lifecycle";
import { type AppContext } from "@/app/context";
import { executeAgentRun } from "@/chat/agent";
import {
  createAgentRunner,
  type AgentRunner,
} from "@/chat/runtime/agent-runner";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { getAssistantReplyText } from "@/chat/services/assistant-reply";
import type { PiMessage } from "@/core/model/pi-messages";
import { isAssistantMessage } from "@/chat/pi/transcript";
import type {
  AgentEnvironment,
  AgentHistory,
  AgentRun,
} from "@/chat/agent/types";
import { executeTurn, type ExecuteTurn } from "@/chat/runtime/turn-execution";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

export function committedHistory(messages: readonly PiMessage[]): AgentHistory {
  return { messages, seqs: messages.map((_, index) => index) };
}

function assistantMessage(text: string): AssistantMessage {
  return fauxAssistantMessage(text);
}

export function realAgentRunner(app: AppContext): AgentRunner {
  return { run: async (run) => await executeAgentRun(app, run) };
}

export function createTestTurnExecution(
  app: AppContext,
  agentRunner: AgentRunner,
): ExecuteTurn {
  return async (run, saveResult) =>
    await executeTurn(
      app,
      agentRunner,
      run,
      saveResult,
      createTurnLifecycle(app),
    );
}

type AgentToolBinders = Pick<
  AgentEnvironment,
  "bindMessageAgent" | "bindSpawnAgent"
>;

export function createModelAgentRunner(
  app: AppContext,
  streamFn: AgentRequestStreamFn,
  binders?: AgentToolBinders,
): AgentRunner {
  return createModelAgentRunnerForRun(app, () => streamFn, binders);
}

export function createModelAgentRunnerForRun(
  appContext: AppContext,
  streamForRun: (run: AgentRun) => AgentRequestStreamFn,
  binders?: AgentToolBinders,
): AgentRunner {
  return createAgentRunner(
    async (app, run) => {
      const { executeAgentRun } = await import("@/chat/agent");
      return await executeAgentRun(app, run, streamForRun(run));
    },
    { app: appContext, ...binders },
  );
}

export function neverRunAgentRunner(): AgentRunner {
  return {
    run: async () => {
      throw new Error("agent runner should not run in this test");
    },
  };
}

export async function deliverAssistantMessagesForTest(
  run: AgentRun,
  replies: Array<{ text: string }>,
  finalHistory?: PiMessage[],
): Promise<PiMessage[]> {
  if (!run.delivery) {
    throw new Error("scripted runner requires assistant delivery");
  }
  const history = finalHistory
    ? finalHistory.slice(0, -replies.length)
    : [...(run.history?.messages ?? [])];
  const firstReplyIndex = (finalHistory?.length ?? 0) - replies.length;
  for (const [index, reply] of replies.entries()) {
    const message =
      finalHistory?.[firstReplyIndex + index] ?? assistantMessage(reply.text);
    if (!isAssistantMessage(message)) {
      throw new Error("scripted reply requires an assistant message");
    }
    const visibleText = getAssistantReplyText(message);
    if (visibleText !== reply.text.trim()) {
      throw new Error(
        `scripted reply text ${JSON.stringify(reply.text)} does not match ` +
          `its assistant message text ${JSON.stringify(visibleText)}`,
      );
    }
    history.push(message);
    await run.delivery(message);
  }
  return history;
}
