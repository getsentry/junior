import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import { resolveAgentDispatchId } from "@/chat/agent-dispatch/work";
import { recordChildAgentEnded } from "@/chat/child-agents/markers";
import { withSenderActors } from "@/chat/child-agents/sender-actors";
import {
  resolveMailboxTurnWork,
  type MailboxTurnWork,
} from "@/chat/task-execution/mailbox-turn";
import type {
  ThreadWorkerContext,
  ThreadWorkerResult,
} from "@/chat/task-execution/worker";

type RunWork = (context: ThreadWorkerContext) => Promise<ThreadWorkerResult>;

type ThreadWorkers = {
  runTurn: (
    context: ThreadWorkerContext,
    work: MailboxTurnWork,
  ) => Promise<ThreadWorkerResult>;
  runDispatch?: (
    context: ThreadWorkerContext,
    dispatchId: string,
  ) => Promise<ThreadWorkerResult>;
  destinations?: Partial<Record<Destination["platform"], RunWork>>;
  state?: StateAdapter | undefined;
};

export async function runThread(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  context: ThreadWorkerContext,
  workers: ThreadWorkers,
): Promise<ThreadWorkerResult> {
  const mailboxTurn = await resolveMailboxTurnWork(app, context);
  if (mailboxTurn) {
    const work = await withSenderActors(app, mailboxTurn);
    if (!work) {
      await context.attempt.ack();
      return { status: "completed" };
    }
    const result = await workers.runTurn(context, work);
    if (result.status === "completed") {
      await recordChildAgentEnded(app, context.conversationId, "success", {
        state: workers.state,
      });
    }
    return result;
  }
  if (workers.runDispatch) {
    const dispatchId = await resolveAgentDispatchId(app, context);
    if (dispatchId) {
      return await workers.runDispatch(context, dispatchId);
    }
  }
  const destination = context.destination;
  const runDestination =
    destination && workers.destinations?.[destination.platform];
  if (runDestination) {
    return await runDestination(context);
  }
  if (destination && context.attempt.messages.length > 0) {
    throw new Error(
      `Conversation ${context.conversationId} has a ${destination.platform} destination but no matching conversation worker`,
    );
  }
  await context.attempt.ack();
  return { status: "completed" };
}
