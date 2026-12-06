/**
 * Who set a hold, checked by code (`restrictions`, `plugin-decision`). The
 * model judges what the action does and quotes the words of the hold. Code
 * finds the messages that hold those words and reads their real authors
 * from the messages, never from labels in their text.
 */
import { LINE_BREAK, unescapeTagText } from "@sentry/junior-plugin-api";
import type { Action, Message } from "@/chat/guardian/guardian";

/** What the action changes, as the model judged it. */
export type ActionEffect = "read" | "sandbox" | "outside";

// A label that the model copied from the start of a rendered line.
const LINE_LABEL = /^\s*\[(?:instruction|other_person|context)\]\s*/;
// Characters around a quote that are not part of the words.
const EDGE = /^[\s"'`.,;:!?()[\]-]+|[\s"'`.,;:!?()[\]-]+$/g;

/** Compare text by its words, not its case, quote marks, or line breaks. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201f\u2033]/g, '"')
    .split(LINE_BREAK)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * The parts of a quote between its ellipses, as each appears in the
 * message. Returns nothing when the quote has no words.
 */
function quoteParts(quote: string): string[] {
  const text = unescapeTagText(quote)
    .split(LINE_BREAK)
    .map((line) => line.replace(LINE_LABEL, ""))
    .join(" ");
  return normalize(text)
    .split("...")
    .map((part) => part.replace(EDGE, ""))
    .filter((part) => /[\p{L}\p{N}]/u.test(part));
}

/** Whether the message holds every part of the quote, in order. */
function quotes(message: Message, parts: readonly string[]): boolean {
  const text = normalize(message.text);
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/**
 * Whether a `restriction` that quotes `hold` counts. A brief holds only an
 * effect outside the Sandbox that the tool's own code does not allow as the
 * agent's own work. Any other line keeps the model's judgment: a person's
 * line holds any action, also one in the Sandbox, and a quote that no
 * message holds cannot be checked.
 */
export function holdCounts(args: {
  action: Pick<Action, "toolDecision">;
  effect: ActionEffect;
  hold: string | null;
  messages: readonly Message[];
}): boolean {
  const parts = quoteParts(args.hold ?? "");
  const sources =
    parts.length > 0
      ? args.messages.filter((message) => quotes(message, parts))
      : [];
  if (sources.length === 0 || !sources.every((message) => message.brief)) {
    return true;
  }
  return (
    args.effect === "outside" && args.action.toolDecision?.decision !== "allow"
  );
}
