import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import {
  cancelWaitingParentMessages,
  dropOwnUnreadLoopReplies,
  reportPersonStopToParent,
  stopChildAgentsBelow,
} from "@/chat/child-agents/stop";
import { stopThreadTree } from "@/threads/session-stop";
import type { ThreadStore } from "@/threads/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { InboundMessageClaim } from "@/chat/task-execution/state";
import {
  claimInboundMessage,
  ensureThreadWake,
  releaseInboundMessage,
  type StopThreadWorkResult,
} from "@/chat/task-execution/store";

export type StopRequest = InboundMessageClaim & { createdAtMs: number };

export type StopThreadResult = StopThreadWorkResult | { status: "duplicate" };

export async function stopThread(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    threadId: string;
    conversationStore?: ThreadStore | undefined;
    message?: StopRequest | undefined;
    queue: ThreadWorkQueue;
    sentAtMs?: number | undefined;
    state?: StateAdapter;
  },
): Promise<StopThreadResult> {
  if (
    args.message &&
    (
      await claimInboundMessage(app, {
        conversationStore: args.conversationStore,
        message: args.message,
        state: args.state ?? app.state,
      })
    ).status === "duplicate"
  ) {
    return { status: "duplicate" };
  }
  let stopSaved = false;
  try {
    const nowMs = Date.now();
    const sentAtMs = args.message?.createdAtMs ?? args.sentAtMs;
    const stoppedAtMs = sentAtMs ?? nowMs;
    await reportPersonStopToParent(app, args.threadId, {
      queue: args.queue,
      state: args.state ?? app.state,
      stoppedAtMs,
    });
    const result = await stopThreadAndChildAgents(app, {
      threadId: args.threadId,
      conversationStore: args.conversationStore,
      nowMs,
      onStopSaved: () => {
        stopSaved = true;
      },
      queue: args.queue,
      sentAtOrBeforeMs: sentAtMs,
      state: args.state,
      stoppedAtMs,
    });
    if (result.status === "requested") {
      await ensureThreadWake(app, {
        threadId: args.threadId,
        conversationStore: args.conversationStore,
        idempotencyKey: `conversation-stop:${args.threadId}:${result.runId}`,
        nowMs,
        queue: args.queue,
        replaceExistingWake: true,
        state: args.state ?? app.state,
      });
    }
    return result;
  } catch (error) {
    if (args.message && !stopSaved) {
      await releaseInboundMessage({
        message: args.message,
        state: args.state ?? app.state,
      });
    }
    throw error;
  }
}

export async function stopThreadAndChildAgents(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: Omit<Parameters<typeof stopThreadTree>[2], "nowMs"> & {
    threadId: string;
    nowMs: number;
  },
): Promise<StopThreadWorkResult> {
  const { threadId, ...options } = args;
  await stopChildAgentsBelow(app, threadId, {
    nowMs: options.nowMs,
    queue: options.queue,
    sentAtOrBeforeMs: options.sentAtOrBeforeMs,
    stoppedAtMs: options.stoppedAtMs,
    state: options.state,
  });
  await cancelWaitingParentMessages(app, threadId, {
    nowMs: options.stoppedAtMs,
    state: options.state,
  });
  const [result] = await stopThreadTree(app, [threadId], options);
  if (!result) throw new Error("Stop returned no result");
  await dropOwnUnreadLoopReplies(app, threadId, options.state);
  return result;
}
