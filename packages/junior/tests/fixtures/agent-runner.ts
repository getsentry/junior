import { createTurnLifecycle } from "@/chat/conversations/turn-lifecycle";
import { type AppContext } from "@/app/context";
import {
  createAgentRunner,
  type AgentRunner,
} from "@/chat/runtime/agent-runner";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { getAssistantReplyText } from "@/chat/services/assistant-reply";
import type { PiMessage } from "@/chat/pi/messages";
import { isAssistantMessage } from "@/chat/pi/transcript";
import type {
  AgentEnvironment,
  AgentHistory,
  AgentRun,
} from "@/chat/agent/types";
import { executeTurn, type ExecuteTurn } from "@/chat/runtime/turn-execution";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";

/**
 * History that earlier Turns committed, with a placeholder seq for each
 * message. Without a `turn_started` event, none of it belongs to the Turn.
 */
export function committedHistory(messages: readonly PiMessage[]): AgentHistory {
  return { messages, seqs: messages.map((_, index) => index) };
}

function assistantMessage(text: string): AssistantMessage {
  return fauxAssistantMessage(text);
}

/**
 * Default harness runner: resolve @/chat/agent at call time so a test's
 * vi.mock of that module is honored regardless of import order, while tests
 * without the mock exercise the real executor.
 */
export function realAgentRunner(app: AppContext): AgentRunner {
  return {
    run: async (run) => {
      const { executeAgentRun } = await import("@/chat/agent");
      return await executeAgentRun(app, run);
    },
  };
}

/** Create native Turn execution with a test AgentRunner. */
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

/** The agent tool binders that the production runner gets. */
type AgentToolBinders = Pick<
  AgentEnvironment,
  "bindMessageAgent" | "bindSpawnAgent"
>;

/**
 * Run the real agent while replacing only model output. Without `binders`,
 * no Turn gets agent tools.
 */
export function createModelAgentRunner(
  app: AppContext,
  streamFn: AgentRequestStreamFn,
  binders?: AgentToolBinders,
): AgentRunner {
  return createModelAgentRunnerForRun(app, () => streamFn, binders);
}

/** Run the real agent while choosing a fixed model stream for each run. */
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

/**
 * Guard runner for paths that must never reach agent execution; failing loud
 * beats silently producing a reply the test did not script.
 */
export function neverRunAgentRunner(): AgentRunner {
  return {
    run: async () => {
      throw new Error("agent runner should not run in this test");
    },
  };
}

/** Deliver explicitly scripted assistant messages from an inline fake runner. */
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
