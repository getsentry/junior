import type { SlackInboundEvent } from "@/chat/ingress/slack-payload";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripInlineCode(line: string): string {
  return line.replace(/(`+)(?:(?!\1)[^\n])*\1/g, " ");
}

function fenceMarkerLength(trimmed: string): number {
  let n = 0;
  while (trimmed[n] === "`") {
    n += 1;
  }
  return n;
}

function singleLineFenceSuffix(trimmed: string): string | undefined {
  const openLen = fenceMarkerLength(trimmed);
  if (openLen < 3) {
    return undefined;
  }
  const afterOpen = trimmed.slice(openLen);
  const closeRel = afterOpen.indexOf("`".repeat(openLen));
  if (closeRel === -1) {
    return undefined;
  }
  return afterOpen.slice(closeRel + openLen);
}

function textOutsideCode(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```")) {
      if (inFence) {
        inFence = false;
        const suffix = trimmed.slice(fenceMarkerLength(trimmed));
        if (suffix.length > 0) {
          out.push(stripInlineCode(suffix));
        }
        continue;
      }
      const suffix = singleLineFenceSuffix(trimmed);
      if (suffix !== undefined) {
        out.push(stripInlineCode(suffix));
        continue;
      }
      inFence = true;
      continue;
    }
    if (inFence) {
      continue;
    }
    out.push(stripInlineCode(line));
  }

  return out.join("\n");
}

export function textMentionsBot(text: string, botUserId: string): boolean {
  if (!botUserId || !text) {
    return false;
  }

  const outside = textOutsideCode(text);
  const id = escapeRegExp(botUserId);
  return new RegExp(`<@${id}(?:\\|[^>]+)?>`).test(outside);
}

export function eventMentionsBot(
  event: Pick<SlackInboundEvent, "blocks" | "text">,
  botUserId: string | undefined,
): boolean {
  return Boolean(
    botUserId &&
    (textMentionsBot(event.text ?? "", botUserId) ||
      event.blocks?.some(
        (block) =>
          block.type === "section" &&
          typeof block.text === "object" &&
          block.text.type === "mrkdwn" &&
          textMentionsBot(block.text.text, botUserId),
      )),
  );
}
