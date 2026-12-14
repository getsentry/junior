import type { AppContext } from "@/app/context-types";
import type {
  MessageAgent,
  MessageAgentInput,
  SpawnAgent,
} from "@/chat/agent/types";
import { findChildAgentThreadId } from "@/chat/child-agents/bindings";
import { readChildThreadSender } from "@/chat/child-agents/child-input";
import type { ChildTurnInbox } from "@/chat/child-agents/create";
import { PARENT_AGENT_TARGET } from "@/chat/child-agents/types";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { enqueueAutomatedInput } from "@/threads/session-stop";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import { wakeCoreInput, writeCoreParentMessage } from "./ingress";

type EngineApp = Pick<AppContext, "config" | "sql">;

export function compat__spawnOnTargetEngine(
  app: EngineApp,
  senderConversationId: string,
  bound: { core: SpawnAgent | undefined; main: SpawnAgent | undefined },
): SpawnAgent | undefined {
  const { core, main } = bound;
  if (!core || !main) return undefined;
  return async (input, call) =>
    (await compat__engineFor(app, senderConversationId)) === "core"
      ? await core(input, call)
      : await main(input, call);
}

export function compat__messageOnTargetEngine(
  app: EngineApp,
  senderConversationId: string,
  bound: { core: MessageAgent | undefined; main: MessageAgent | undefined },
): MessageAgent | undefined {
  const { core, main } = bound;
  if (!core || !main) return undefined;
  return async (input, call) => {
    const target =
      (await agentMessageTarget(app, senderConversationId, input)) ??
      senderConversationId;
    return (await compat__engineFor(app, target)) === "core"
      ? await core(input, call)
      : await main(input, call);
  };
}

async function agentMessageTarget(
  app: Pick<AppContext, "sql">,
  senderConversationId: string,
  input: MessageAgentInput,
): Promise<string | undefined> {
  if (input.to === PARENT_AGENT_TARGET) {
    return (await readChildThreadSender(app, senderConversationId))
      ?.parentConversationId;
  }
  return (
    (await findChildAgentThreadId(app, {
      parentConversationId: senderConversationId,
      target: input.to,
    })) ?? input.to
  );
}

export function compat__coreChildInbox(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
): ChildTurnInbox {
  return {
    write: async (message) => await writeCoreParentMessage(app, message),
    wake: async (message) => await wakeCoreInput(app, message),
  };
}

export async function compat__enqueueUpdateOnMain(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  queue: ThreadWorkQueue,
): Promise<void> {
  await enqueueAutomatedInput(app, {
    message,
    queue,
    queueDelayMs: app.config.bot.eventWaitMs,
    state: app.state,
  });
}
