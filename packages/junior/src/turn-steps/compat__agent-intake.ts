// Compat: delete with main's mailbox. After a flip of `JUNIOR_TURN_ENGINE`,
// a team's open Turns run on in the old engine. Each new task, message and
// update that they send goes to the configured engine's intake, so the
// exclusivity check hands each Conversation to the new engine as the old
// engine's Turns end (`compat__whileCoreIdle`, `compat__holdWhileMainRuns`).
import type { AppContext } from "@/app/context-types";
import type { ChildTurnInbox } from "@/chat/child-agents/create";
import { enqueueAutomatedInput } from "@/chat/conversations/session-stop";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessage } from "@/chat/task-execution/store";
import { wakeCoreInput, writeCoreParentMessage } from "./ingress";

/**
 * Calls `core` while the configured engine is core, else `main`, read at
 * each call. Undefined when either binding is, as both bind one Actor.
 */
export function compat__onConfiguredEngine<A extends unknown[], R>(
  app: Pick<AppContext, "config">,
  bound: {
    core: ((...args: A) => R) | undefined;
    main: ((...args: A) => R) | undefined;
  },
): ((...args: A) => R) | undefined {
  const { core, main } = bound;
  if (!core || !main) return undefined;
  return (...args) => (app.config.turnEngine === "core" ? core : main)(...args);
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
 * configured engine is main, as main's own child sends it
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
