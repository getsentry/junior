import { describe, expect, it } from "vitest";

import { textWithoutCardUrls } from "../src/client/threads/transcriptRenderModel";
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
  it("drops the bare URL of a card that the message shows", () => {
    const message: TranscriptViewMessage = {
      sourceSeq: 0,
      role: "assistant",
      parts: [],
      cards: [card("shown"), card("inline")],
    };
    expect(
      textWithoutCardUrls(
        message,
        "Republished it.\n\nhttps://shown.example.dev/\n\nAlso see https://inline.example.dev/ here.\n\nhttps://other.example.dev/",
      ),
    ).toBe(
      "Republished it.\n\nAlso see https://inline.example.dev/ here.\n\nhttps://other.example.dev/",
    );
  });
});
