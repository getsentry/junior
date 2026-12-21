import * as z from "zod";
import type { EngineContext } from "@/core/engine-context";
import type { UnreadInput } from "@/core/turn/inbox";
import { markSearchableEvents } from "@/thread-events/search-watermark";
import {
  insertEventRows,
  readEventCursor,
  unseenEvents,
} from "@/thread-events/store";

export const INPUT_MESSAGE_PAYLOAD_FIELD = "message";

const INPUT_MESSAGE_ID_PREFIX = "inbox:";

export const inputMessageSchema = z
  .object({
    messageId: z.string().min(1).optional(),
    text: z.string(),
    authorIdentityId: z.string().min(1).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type InputMessage = z.output<typeof inputMessageSchema>;

const inputMessagePayloadSchema = z.object({
  [INPUT_MESSAGE_PAYLOAD_FIELD]: inputMessageSchema.optional(),
});

export function readInputMessage(payload: unknown): InputMessage | undefined {
  return inputMessagePayloadSchema.parse(payload)[INPUT_MESSAGE_PAYLOAD_FIELD];
}

export function defaultInputMessageId(inputId: string): string {
  return `${INPUT_MESSAGE_ID_PREFIX}${inputId}`;
}

export function inputIdOfMessageId(messageId: string): string | undefined {
  return messageId.startsWith(INPUT_MESSAGE_ID_PREFIX)
    ? messageId.slice(INPUT_MESSAGE_ID_PREFIX.length)
    : undefined;
}

export function inputMessageKey(messageId: string): string {
  return `message:${messageId}`;
}

export type TakenInputMessage = {
  inputId: string;
  actorIdentityId: string | null;
  messageId: string;
  message: InputMessage;
  sentAt: Date;
};

export function takenInputMessages(
  taken: readonly UnreadInput[],
  fallback: ReadonlyMap<string, InputMessage>,
): TakenInputMessage[] {
  return taken.map((input) => {
    const message =
      readInputMessage(input.payload) ?? fallback.get(input.inputId);
    if (!message) {
      throw new Error(`Input ${input.inputId} has no Message to write`);
    }
    return {
      inputId: input.inputId,
      actorIdentityId: input.actorIdentityId,
      messageId: message.messageId ?? defaultInputMessageId(input.inputId),
      message,
      sentAt: input.sentAt,
    };
  });
}

export async function writeInputMessages(
  {
    executor,
    recordInputsTaken,
  }: Pick<EngineContext, "executor" | "recordInputsTaken">,
  turn: { threadId: string; turnId: string },
  messages: readonly TakenInputMessage[],
  firstOfTurn: boolean,
): Promise<void> {
  if (messages.length === 0) return;
  const { threadId } = turn;
  const pending = await unseenEvents(
    executor,
    threadId,
    messages.map((taken) => ({
      ...taken,
      idempotencyKey: inputMessageKey(taken.messageId),
    })),
  );
  if (pending.length > 0) {
    await insertInputMessageRows({ executor }, turn, pending);
  }
  await recordInputsTaken(
    { executor },
    {
      threadId,
      messageIds: messages.map((taken) => taken.messageId),
      firstOfTurn,
      actorIdentityId: messages[0]!.actorIdentityId,
    },
  );
}

async function insertInputMessageRows(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
  pending: ReadonlyArray<TakenInputMessage & { idempotencyKey: string }>,
): Promise<void> {
  const { threadId } = turn;
  const cursor = await readEventCursor(executor, threadId);
  await insertEventRows(
    executor,
    threadId,
    cursor,
    pending.map(({ messageId, message, sentAt, idempotencyKey }) => ({
      type: "message",
      schemaVersion: 1,
      payload: {
        messageId,
        role: "user",
        text: message.text,
        ...(message.meta ? { meta: message.meta } : undefined),
      },
      idempotencyKey,
      actorIdentityId: message.authorIdentityId,
      turnId: turn.turnId,
      createdAtMs: sentAt.getTime(),
    })),
  );
  await markSearchableEvents(executor, threadId, {
    nextSeq: cursor.nextSeq,
    types: pending.map(() => "message"),
  });
}
