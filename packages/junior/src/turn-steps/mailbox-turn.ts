import type { WebActor } from "@/chat/actor";
import type { ThreadAuthor } from "@/threads/message-meta";

export function webMessageAuthor(actor: WebActor): ThreadAuthor {
  return {
    email: actor.email,
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
    userId: actor.userId,
    ...(actor.userName ? { userName: actor.userName } : undefined),
  };
}

export const EVENT_WAIT_PER_EXTRA_MESSAGE_MS = 5_000;
export const EVENT_MAX_WAIT_MS = 60_000;

export function eventBatchWaitMs(count: number, eventWaitMs: number): number {
  return Math.min(
    EVENT_MAX_WAIT_MS,
    eventWaitMs + EVENT_WAIT_PER_EXTRA_MESSAGE_MS * (count - 1),
  );
}
