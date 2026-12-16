import { LINE_BREAK, unescapeTagText } from "@sentry/junior-plugin-api";
import type { Action, Message } from "@/chat/guardian/guardian";

export type ActionEffect = "read" | "sandbox" | "outside";

const LINE_LABEL = /^\s*\[(?:instruction|context)\]\s*/;
const EDGE = /^[\s"'`.,;:!?()[\]-]+|[\s"'`.,;:!?()[\]-]+$/g;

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

export function holdCounts(args: {
  action: Pick<Action, "toolDecision">;
  effect: ActionEffect;
  hold: string | null;
  messages: readonly Message[];
}): boolean {
  const parts = quoteParts(args.hold ?? "");
  const sources =
    parts.length > 0
      ? args.messages.filter(
          (message) => message.from !== "context" && quotes(message, parts),
        )
      : [];
  if (sources.length === 0 || !sources.every((message) => message.brief)) {
    return true;
  }
  return (
    args.effect === "outside" && args.action.toolDecision?.decision !== "allow"
  );
}
