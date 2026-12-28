import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import type { StateAdapter } from "chat";
import {
  cancelWaitingParentMessages,
  dropOwnUnreadLoopReplies,
  reportPersonStopToParent,
  stopChildAgentsBelow,
} from "@/threads/actions/stop-child-agents";
import {
  stopThreadTree,
  type StopThreadWorkResult,
} from "@/threads/actions/session-stop";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";
import type { ThreadStore } from "@/threads/store";
import type { InboundMessageClaim } from "@/turn-inputs/inbound-message";

export type StopRequest = InboundMessageClaim & { createdAtMs: number };

export type StopThreadResult = StopThreadWorkResult | { status: "duplicate" };

function stopClaimKey(message: StopRequest): string {
  return `junior:stop-claim:${message.threadId}:${message.inboundMessageId}`;
}

export async function stopThread(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  args: {
    threadId: string;
    threadStore?: ThreadStore | undefined;
    message?: StopRequest | undefined;
    returnedToUserIds?: readonly string[] | undefined;
    sentAtMs?: number | undefined;
    state?: StateAdapter;
  },
): Promise<StopThreadResult> {
  const state = args.state ?? app.state;
  if (
    args.message &&
    !(await state.setIfNotExists(
      stopClaimKey(args.message),
      true,
      JUNIOR_THREAD_STATE_TTL_MS,
    ))
  ) {
    return { status: "duplicate" };
  }
  let stopSaved = false;
  try {
    const nowMs = Date.now();
    const sentAtMs = args.message?.createdAtMs ?? args.sentAtMs;
    const stoppedAtMs = sentAtMs ?? nowMs;
    await reportPersonStopToParent(app, args.threadId, { stoppedAtMs });
    const result = await stopThreadAndChildAgents(app, {
      threadId: args.threadId,
      threadStore: args.threadStore,
      nowMs,
      onStopSaved: () => {
        stopSaved = true;
      },
      returnedToUserIds: args.returnedToUserIds,
      sentAtOrBeforeMs: sentAtMs,
      state: args.state,
      stoppedAtMs,
    });
    return result;
  } catch (error) {
    if (args.message && !stopSaved) {
      await state.delete(stopClaimKey(args.message));
    }
    throw error;
  }
}

export async function stopThreadAndChildAgents(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "catalog" | "plugins"> &
    Pick<AttachmentsContext, "attachmentStorage"> &
    GatewayProvidersContext &
    CoreHooksContext,
  args: Omit<Parameters<typeof stopThreadTree>[2], "nowMs"> & {
    threadId: string;
    nowMs: number;
  },
): Promise<StopThreadWorkResult> {
  const { threadId, ...options } = args;
  await stopChildAgentsBelow(app, threadId, {
    nowMs: options.nowMs,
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
  await dropOwnUnreadLoopReplies(app, threadId);
  return result;
}
