// Compat: delete with main's mailbox. Each new task, message and update goes
// to the intake of its target's engine (`compat__engineFor`), so the
// exclusivity check hands each Conversation to that engine as the other
// engine's Turns end (`compat__whileCoreIdle`, `compat__holdWhileMainRuns`).
import type { AppContext } from "@/app/context-types";
import type {
  MessageAgent,
  MessageAgentInput,
  SpawnAgent,
} from "@/chat/agent/types";
import { findChildAgentConversationId } from "@/chat/child-agents/bindings";
import { readChildConversationSender } from "@/chat/child-agents/child-input";
import type { ChildTurnInbox } from "@/chat/child-agents/create";
import { PARENT_AGENT_TARGET } from "@/chat/child-agents/types";
import { compat__engineFor } from "@/chat/configuration/compat__turn-engine";
import { enqueueAutomatedInput } from "@/conversations/session-stop";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import { wakeCoreInput, writeCoreParentMessage } from "./ingress";

type EngineApp = Pick<AppContext, "config" | "sql">;

/**
 * Starts a child on its root's engine, which is the sender's root's. Undefined
 * when either binding is, as both bind one Actor.
 */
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

/**
 * Sends an agent message through the intake of its target's engine: the
 * parent's, a child's, or another top-level agent's. A target that does not
 * resolve uses the sender's engine, and the binding reports the error.
 * Undefined when either binding is, as both bind one Actor.
 */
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

// The Conversation that `bindMessageAgent` sends `input` to.
async function agentMessageTarget(
  app: Pick<AppContext, "sql">,
  senderConversationId: string,
  input: MessageAgentInput,
): Promise<string | undefined> {
  if (input.to === PARENT_AGENT_TARGET) {
    return (await readChildConversationSender(app, senderConversationId))
      ?.parentConversationId;
  }
  return (
    (await findChildAgentConversationId(app, {
      parentConversationId: senderConversationId,
      target: input.to,
    })) ?? input.to
  );
}

/** The core Turn inbox of child agents: a write in the caller's commit. */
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

/**
 * A core child's update to its parent through main's intake, while the
 * parent's engine is main, as main's own child sends it
 * (`enqueueStarterUpdate`). It wakes the parent itself.
 */
export async function compat__enqueueUpdateOnMain(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  queue: ConversationWorkQueue,
): Promise<void> {
  await enqueueAutomatedInput(app, {
    message,
    queue,
    queueDelayMs: app.config.bot.eventWaitMs,
    state: app.state,
  });
}
