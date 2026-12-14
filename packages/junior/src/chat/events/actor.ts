import type { Actor } from "@/chat/actor";

export const EVENT_AUTHOR_ID = "UJRNEVENT";

export const EVENT_MESSAGE_AUTHOR = {
  fullName: "System event",
  isBot: true,
  userId: EVENT_AUTHOR_ID,
  userName: "junior-event",
} as const;

export const EVENT_SYSTEM_ACTOR = {
  platform: "system",
  name: "event",
} as const satisfies Actor;

export function isEventThreadMessage(message: {
  author?: { userId?: string };
  meta?: { eventType?: string };
}): boolean {
  return (
    Boolean(message.meta?.eventType) || isEventAuthorId(message.author?.userId)
  );
}

export function eventBotAuthorId(provider: string, handle: string): string {
  return `${EVENT_AUTHOR_ID}:${provider}:${handle.toLowerCase()}`;
}

export function isEventAuthorId(id: string | undefined): boolean {
  return (
    id === EVENT_AUTHOR_ID || Boolean(id?.startsWith(`${EVENT_AUTHOR_ID}:`))
  );
}
