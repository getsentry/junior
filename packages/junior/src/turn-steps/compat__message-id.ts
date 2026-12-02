// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's readers find a person's visible message by its
// message id, and a core input's payload has none, so it comes from the
// input's inbox row.

const PERSON_MESSAGE_ID_PREFIX = "inbox:";

/** The visible message id of a core Turn's input, for main's readers. */
export function compat__personMessageId(inputId: string): string {
  return `${PERSON_MESSAGE_ID_PREFIX}${inputId}`;
}

/** Whether a visible message id is a core Turn's input. */
export function compat__isPersonMessageId(messageId: string): boolean {
  return messageId.startsWith(PERSON_MESSAGE_ID_PREFIX);
}
