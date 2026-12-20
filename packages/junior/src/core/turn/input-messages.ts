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
    awaitsReply: z.literal(true).optional(),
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

export function inputMessageMeta(
  message: InputMessage,
  firstOfTurn: boolean,
): Record<string, unknown> | undefined {
  return message.meta && firstOfTurn && message.awaitsReply
    ? { ...message.meta, replied: false }
    : message.meta;
}

export type TakenInputMessage = {
  inputId: string;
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
      messageId: message.messageId ?? defaultInputMessageId(input.inputId),
      message,
      sentAt: input.sentAt,
    };
  });
}

export async function writeInputMessages(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  messages: readonly TakenInputMessage[],
  firstOfTurn: boolean,
): Promise<void> {
  const pending = await unseenEvents(
    executor,
    threadId,
    messages.map((taken, index) => ({
      ...taken,
      idempotencyKey: inputMessageKey(taken.messageId),
      firstOfTurn: firstOfTurn && index === 0,
    })),
  );
  if (pending.length === 0) return;
  const cursor = await readEventCursor(executor, threadId);
  await insertEventRows(
    executor,
    threadId,
    cursor,
    pending.map(
      ({ messageId, message, sentAt, idempotencyKey, firstOfTurn }) => {
        const meta = inputMessageMeta(message, firstOfTurn);
        return {
          type: "message",
          schemaVersion: 1,
          payload: {
            messageId,
            role: "user",
            text: message.text,
            ...(meta ? { meta } : undefined),
          },
          idempotencyKey,
          actorIdentityId: message.authorIdentityId,
          createdAtMs: sentAt.getTime(),
        };
      },
    ),
  );
  await markSearchableEvents(executor, threadId, {
    nextSeq: cursor.nextSeq,
    types: pending.map(() => "message"),
  });
}
