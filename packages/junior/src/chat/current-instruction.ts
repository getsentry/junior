import {
  escapeTagTextAndQuotes,
  findTag,
  renderTag,
  unescapeTagText,
} from "@sentry/junior-plugin-api";
import { authorAttrs, type TagAuthor } from "@/chat/input-tags";

const CURRENT_INSTRUCTION_TAG = "current-instruction";

export function renderCurrentInstruction(
  instruction: string,
  attrs?: TagAuthor & { slackTs?: string },
): string {
  return renderTag(
    CURRENT_INSTRUCTION_TAG,
    { ...authorAttrs(attrs), slack_ts: attrs?.slackTs },
    [escapeTagTextAndQuotes(instruction)],
  );
}

export function hasCurrentInstruction(text: string): boolean {
  return findTag(text, CURRENT_INSTRUCTION_TAG) !== undefined;
}

export function unwrapCurrentInstruction(text: string): string | undefined {
  const block = instructionBlock(text);
  return block === undefined ? undefined : unescapeTagText(block.body);
}

function instructionBlock(text: string) {
  const block = findTag(text, CURRENT_INSTRUCTION_TAG);
  if (!block) return undefined;
  const bodyStart = block.start + block.opening.length;
  const closeStart = block.end - CURRENT_INSTRUCTION_TAG.length - 3;
  return text[bodyStart] === "\n" && text[closeStart - 1] === "\n"
    ? block
    : undefined;
}
