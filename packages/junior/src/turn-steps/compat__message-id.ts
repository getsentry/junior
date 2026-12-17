import * as z from "zod";
import { isWebMessageId } from "@/threads/web-message-id";

const PERSON_MESSAGE_ID_PREFIX = "inbox:";

const messageIdPayloadSchema = z.object({
  compat__messageId: z.string().min(1).optional(),
});

export function compat__personMessageId(input: {
  inputId: string;
  payload: unknown;
}): string {
  return (
    messageIdPayloadSchema.parse(input.payload).compat__messageId ??
    `${PERSON_MESSAGE_ID_PREFIX}${input.inputId}`
  );
}

export function compat__isPersonMessageId(messageId: string): boolean {
  return (
    messageId.startsWith(PERSON_MESSAGE_ID_PREFIX) || isWebMessageId(messageId)
  );
}

export function compat__personMessageInputId(
  messageId: string,
): string | undefined {
  return messageId.startsWith(PERSON_MESSAGE_ID_PREFIX)
    ? messageId.slice(PERSON_MESSAGE_ID_PREFIX.length)
    : undefined;
}
