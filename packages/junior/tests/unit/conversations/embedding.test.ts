import { describe, expect, it } from "vitest";
import { embeddedText } from "@/conversations/embedding";

describe("embeddedText", () => {
  it("does not cut an emoji in half at the limit", () => {
    const text = `${"a".repeat(7_999)}😀tail`;
    expect(embeddedText(text)).toBe("a".repeat(7_999));
  });

  it("keeps an emoji that ends at the limit", () => {
    const text = `${"a".repeat(7_998)}😀tail`;
    expect(embeddedText(text)).toBe(`${"a".repeat(7_998)}😀`);
  });
});
