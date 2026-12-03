// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's readers find a person's visible message by its
// message id. A web input keeps main's id, which the API returns. Any other
// core input's payload has none, so it comes from the input's inbox row.
import * as z from "zod";
import { isWebMessageId } from "@/chat/conversations/web-message-id";

const PERSON_MESSAGE_ID_PREFIX = "inbox:";

// The one payload field that this reads, as `turnInputPayloadSchema` has it.
const messageIdPayloadSchema = z.object({
  compat__messageId: z.string().min(1).optional(),
});

/** The visible message id of a core Turn's input, for main's readers. */
export function compat__personMessageId(input: {
  inputId: string;
  payload: unknown;
}): string {
  return (
    messageIdPayloadSchema.parse(input.payload).compat__messageId ??
    `${PERSON_MESSAGE_ID_PREFIX}${input.inputId}`
  );
}

/** Whether a visible message id is a core Turn's input. */
export function compat__isPersonMessageId(messageId: string): boolean {
  return (
    messageId.startsWith(PERSON_MESSAGE_ID_PREFIX) || isWebMessageId(messageId)
  );
}

/**
 * The inbox row id in a core Turn input's visible message id, if it has one.
 * A web input's id is main's, which names no row.
 */
export function compat__personMessageInputId(
  messageId: string,
): string | undefined {
  return messageId.startsWith(PERSON_MESSAGE_ID_PREFIX)
    ? messageId.slice(PERSON_MESSAGE_ID_PREFIX.length)
    : undefined;
}
