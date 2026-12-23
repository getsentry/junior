import { and, eq } from "drizzle-orm";
import * as z from "zod";
import {
  threadNoticeKindSchema,
  type ThreadNoticeKind,
} from "@/threads/history";
import { toStoredThreadMessage } from "@/threads/messages";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreadEvents } from "@/db/schema";
import type { HostEngineContext } from "@/turn-steps/engine-context";

const failureNoticeMessageId = (turnId: string) =>
  `${turnId}:assistant:failure`;

const signInNoticeMessageId = (
  turnId: string,
  link: { kind: string; provider: string; expiresAtMs: number },
) =>
  `${turnId}:assistant:sign-in:${link.kind}:${link.provider}:${link.expiresAtMs}`;

const legacyIsNoticeMessageId = (messageId: string) =>
  messageId.endsWith(":assistant:failure") ||
  messageId.includes(":assistant:sign-in:");

export const isNoticeMessage = (message: {
  id: string;
  noticeKind?: ThreadNoticeKind;
}) => message.noticeKind !== undefined || legacyIsNoticeMessageId(message.id);

const noticePayloadSchema = z
  .object({
    messageId: z.string(),
    role: z.literal("assistant"),
    text: z.string().min(1),
    noticeKind: threadNoticeKindSchema.optional(),
  })
  .refine((payload) =>
    isNoticeMessage({ id: payload.messageId, noticeKind: payload.noticeKind }),
  );

export async function findFailureNoticeSeq(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<number | undefined> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
        eq(
          juniorThreadEvents.idempotencyKey,
          `message:${failureNoticeMessageId(turn.turnId)}`,
        ),
      ),
    );
  return row?.seq;
}

export async function hasFailureNotice(
  ctx: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<boolean> {
  return (await findFailureNoticeSeq(ctx, turn)) !== undefined;
}

export async function writeFailureNotice(
  ctx: Pick<HostEngineContext, "executor" | "state">,
  args: {
    botName: string;
    threadId: string;
    turnId: string;
    text: string;
    createdAtMs: number;
    slack: boolean;
  },
): Promise<number> {
  return await writeNotice(ctx, args, {
    id: failureNoticeMessageId(args.turnId),
    kind: "failure",
    botName: args.botName,
    text: args.text,
    createdAtMs: args.createdAtMs,
    slack: args.slack,
  });
}

export async function writeSignInNotice(
  ctx: Pick<HostEngineContext, "executor" | "state">,
  args: {
    botName: string;
    threadId: string;
    turnId: string;
    link: { kind: string; provider: string; expiresAtMs: number };
    text: string;
  },
): Promise<number> {
  return await writeNotice(ctx, args, {
    id: signInNoticeMessageId(args.turnId, args.link),
    kind: "sign_in",
    botName: args.botName,
    text: args.text,
    createdAtMs: Date.now(),
    slack: true,
  });
}

export function noticeText(
  row: Pick<typeof juniorThreadEvents.$inferSelect, "type" | "payload">,
): string | undefined {
  return row.type === "message"
    ? noticePayloadSchema.safeParse(row.payload).data?.text
    : undefined;
}

async function writeNotice(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  { threadId, turnId }: { threadId: string; turnId: string },
  notice: {
    id: string;
    kind: ThreadNoticeKind;
    botName: string;
    text: string;
    createdAtMs: number;
    slack: boolean;
  },
): Promise<number> {
  const message = toStoredThreadMessage({
    id: notice.id,
    role: "assistant",
    text: normalizeThreadText(notice.text),
    createdAtMs: notice.createdAtMs,
    author: { userName: notice.botName, isBot: true },
    ...(notice.slack ? { meta: { source: "slack" as const } } : undefined),
  });
  const idempotencyKey = `message:${message.messageId}`;
  await createSqlThreadEventStore(executor, state).append(threadId, [
    {
      idempotencyKey,
      turnId,
      createdAtMs: message.createdAtMs,
      data: {
        type: "message",
        messageId: message.messageId,
        role: message.role,
        text: message.text,
        noticeKind: notice.kind,
        ...(message.meta ? { meta: message.meta } : undefined),
      },
    },
  ]);
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
      ),
    );
  if (!row) {
    throw new Error(`No event ${idempotencyKey} in Thread ${threadId}`);
  }
  return row.seq;
}
