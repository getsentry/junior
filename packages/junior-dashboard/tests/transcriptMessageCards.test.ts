import { describe, expect, it } from "vitest";

import { messageCardsAfterText } from "../src/client/threads/transcriptRenderModel";
import type { TranscriptViewMessage } from "../src/client/types";

function card(slug: string) {
  return {
    kind: "object" as const,
    plugin: "junior",
    key: `artifact:${slug}`,
    objectType: "web_page" as const,
    title: slug,
    label: slug,
    url: `https://${slug}.example.dev/`,
  };
}

describe("message cards", () => {
  it("leaves out a card whose bare URL stands alone in the text", () => {
    const message: TranscriptViewMessage = {
      sourceSeq: 0,
      role: "assistant",
      parts: [
        {
          type: "text",
          text: "Republished it.\n\nhttps://shown.example.dev/\n\nAlso see https://inline.example.dev/ here.",
        },
      ],
      cards: [card("shown"), card("inline")],
    };
    expect(messageCardsAfterText(message)).toEqual([card("inline")]);
  });
});
