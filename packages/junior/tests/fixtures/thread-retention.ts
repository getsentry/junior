import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorDestinations,
} from "@/db/schema";
import type { JuniorDestinationVisibility } from "@/db/schema/destinations";
import type { JuniorSqlDatabase } from "@/db/db";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const BASE_MS = Date.UTC(2026, 0, 1);

export async function seedDestination(
  executor: JuniorSqlDatabase,
  visibility: JuniorDestinationVisibility,
): Promise<string> {
  const id = randomUUID();
  await executor
    .db()
    .insert(juniorDestinations)
    .values({
      id,
      provider: "slack",
      providerTenantId: "T1",
      providerDestinationId: `C-${id.slice(0, 8)}`,
      kind: "channel",
      visibility,
      createdAt: new Date(BASE_MS),
      updatedAt: new Date(BASE_MS),
    });
  return id;
}

export async function seedThread(
  executor: JuniorSqlDatabase,
  args: {
    conversationId: string;
    destinationId?: string;
    lastActivityAtMs: number;
    parentConversationId?: string;
    title?: string | null;
    channelName?: string | null;
    withContent?: boolean;
  },
): Promise<void> {
  const at = new Date(args.lastActivityAtMs);
  const [parent] = args.parentConversationId
    ? await executor
        .db()
        .select({ rootThreadId: juniorThreads.rootThreadId })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, args.parentConversationId))
    : [];
  const [destination] =
    args.destinationId && !args.parentConversationId
      ? await executor
          .db()
          .select({ visibility: juniorDestinations.visibility })
          .from(juniorDestinations)
          .where(eq(juniorDestinations.id, args.destinationId))
      : [];
  await executor
    .db()
    .insert(juniorThreads)
    .values({
      threadId: args.conversationId,
      schemaVersion: 1,
      destinationId: args.destinationId ?? null,
      parentThreadId: args.parentConversationId ?? null,
      rootThreadId: args.parentConversationId
        ? (parent?.rootThreadId ?? args.parentConversationId)
        : args.conversationId,
      kind: args.parentConversationId ? "task" : "thread",
      title: args.title === undefined ? "A title" : args.title,
      channelName: args.channelName === undefined ? "eng" : args.channelName,
      actor: { platform: "slack", slackUserId: "U1", teamId: "T1" },
      createdAt: new Date(BASE_MS),
      lastActivityAt: at,
      updatedAt: at,
      executionStatus: "idle",
      visibility: destination
        ? destination.visibility === "public"
          ? "public"
          : "private"
        : null,
    });
  if (args.withContent !== false) {
    await executor
      .db()
      .insert(juniorThreadEvents)
      .values({
        threadId: args.conversationId,
        seq: 0,
        historyVersion: 0,
        schemaVersion: 1,
        type: "message",
        payload: { messageId: "m1", role: "user", text: "hi" },
        createdAt: at,
      });
  }
}
