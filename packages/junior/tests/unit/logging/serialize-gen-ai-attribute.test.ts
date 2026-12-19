import { describe, expect, it } from "vitest";
import { serializeGenAiAttribute } from "@/chat/logging";

describe("serializeGenAiAttribute", () => {
  it("redacts secret-looking strings before emitting trace attributes", () => {
    const slackToken = [
      "xoxb",
      "1234567890",
      "abcdefghijklmnopqrstuvwxyz",
    ].join("-");
    const serialized = serializeGenAiAttribute({
      bearer: "Bearer abcdefghijklmnopqrstuvwxyz1234567890",
      openai: "sk-abcdefghijklmnopqrstuvwxyz1234567890",
      slack: slackToken,
      nested: {
        privateKey: [
          "-----BEGIN PRIVATE KEY-----",
          "super-secret-material",
          "-----END PRIVATE KEY-----",
        ].join("\n"),
      },
    });

    expect(serialized).toContain("Bearer abcd...7890");
    expect(serialized).toContain("sk-a...7890");
    expect(serialized).toContain("xoxb...wxyz");
    expect(serialized).toContain("...redacted...");
    expect(serialized).not.toContain("abcdefghijklmnopqrstuvwxyz1234567890");
    expect(serialized).not.toContain("super-secret-material");
  });

  it("keeps every message of a long, deep value", () => {
    const messages = Array.from({ length: 120 }, (_, index) => ({
      role: "user",
      content: `${index}:${"x".repeat(1_000)}`,
    }));
    let deep: Record<string, unknown> = { leaf: "bottom" };
    for (let level = 0; level < 12; level += 1) deep = { child: deep };

    const parsed = JSON.parse(serializeGenAiAttribute({ messages, deep })!);

    expect(parsed.messages).toHaveLength(120);
    expect(parsed.messages[119].content).toMatch(/^119:/);
    expect(JSON.stringify(parsed.deep)).toContain("bottom");
  });

  it("marks only real cycles and keeps shared values", () => {
    const shared = { name: "shared" };
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic["self"] = cyclic;
    const list: unknown[] = ["item"];
    list.push(list);

    expect(
      JSON.parse(
        serializeGenAiAttribute({ a: shared, b: shared, cyclic, list })!,
      ),
    ).toEqual({
      a: { name: "shared" },
      b: { name: "shared" },
      cyclic: { name: "loop", self: "[circular]" },
      list: ["item", "[circular]"],
    });
  });

  it("replaces blobs with their size", () => {
    expect(
      JSON.parse(serializeGenAiAttribute({ data: "a".repeat(300) })!),
    ).toEqual({ data: "[omitted:300]" });
  });
});
