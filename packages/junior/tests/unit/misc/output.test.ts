import { getAppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { slackOutputPolicy, splitSlackReplyText } from "@/chat/slack/output";
import {
  ensureBlockSpacing,
  normalizeSlackReplyMarkdown,
} from "@/chat/slack/mrkdwn";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

describe("normalizeSlackReplyMarkdown", () => {
  it("normalizes line endings and block spacing for Slack replies", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "one\r\n- item a\n- item b\r\n\r\ntwo   ",
      ),
    ).toBe("one\n\n- item a\n- item b\n\ntwo");
  });

  it("wraps a bare URL adjacent to bold markers — the core bug", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "**PR is up: https://github.com/getsentry/sentry-docs/pull/18263**",
      ),
    ).toBe(
      "**PR is up: <https://github.com/getsentry/sentry-docs/pull/18263>**",
    );
  });

  it("does not convert CommonMark bold — markdown_text renders it natively", () => {
    expect(normalizeSlackReplyMarkdown(getAppContext(), "**bold text**")).toBe(
      "**bold text**",
    );
  });

  it("wraps a standalone bare URL", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "See https://example.com for details.",
      ),
    ).toBe("See <https://example.com> for details.");
  });

  it("turns a bare Slack user ID into a mention outside code", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "thanks @U0ALICE01 and <@U0BOB0001>; not `@U0CODE001`, @URGENT, or me@U0MAIL001.com",
      ),
    ).toBe(
      "thanks <@U0ALICE01> and <@U0BOB0001>; not `@U0CODE001`, @URGENT, or me@U0MAIL001.com",
    );
  });

  it("does not double-wrap an already-explicit Slack link", () => {
    expect(
      normalizeSlackReplyMarkdown(getAppContext(), "<https://example.com>"),
    ).toBe("<https://example.com>");
  });

  it("does not double-wrap an existing labeled Slack link", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "<https://example.com|label>",
      ),
    ).toBe("<https://example.com|label>");
  });

  it("preserves URL inside inline code", () => {
    expect(
      normalizeSlackReplyMarkdown(getAppContext(), "`https://example.com/*`"),
    ).toBe("`https://example.com/*`");
  });

  it("preserves URL inside a fenced code block", () => {
    const input = "before\n```\nhttps://example.com/*\n```\nafter";
    expect(normalizeSlackReplyMarkdown(getAppContext(), input)).toBe(
      "before\n\n```\nhttps://example.com/*\n```\n\nafter",
    );
  });

  it("preserves a Markdown link without converting it", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "[PR](https://github.com/org/repo/pull/1)",
      ),
    ).toBe("[PR](https://github.com/org/repo/pull/1)");
  });

  it("peels trailing sentence punctuation outside the URL", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "See https://example.com/foo.",
      ),
    ).toBe("See <https://example.com/foo>.");
  });

  it("preserves balanced parentheses inside a URL", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "See https://en.wikipedia.org/wiki/Foo_(bar) for info.",
      ),
    ).toBe("See <https://en.wikipedia.org/wiki/Foo_(bar)> for info.");
  });

  it("preserves URL query strings and fragments", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "https://example.com/search?q=foo&bar=1#section",
      ),
    ).toBe("<https://example.com/search?q=foo&bar=1#section>");
  });

  it("preserves URLs with underscores", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "https://example.com/foo_bar/baz",
      ),
    ).toBe("<https://example.com/foo_bar/baz>");
  });

  it("preserves a Markdown link whose URL contains balanced parentheses", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "[wiki](https://en.wikipedia.org/wiki/Foo_(bar))",
      ),
    ).toBe("[wiki](https://en.wikipedia.org/wiki/Foo_(bar))");
  });

  it("peels an enclosing closing parenthesis outside a bare URL", () => {
    expect(
      normalizeSlackReplyMarkdown(getAppContext(), "(https://example.com/foo)"),
    ).toBe("(<https://example.com/foo>)");
  });

  it("stops URL scan at pipe to prevent Slack link label spoofing", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "https://evil.com|trusted.com",
      ),
    ).toBe("<https://evil.com>|trusted.com");
  });

  it("stops URL scan at * so glued emphasis markers stay outside", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "see https://example.com**bold** here",
      ),
    ).toBe("see <https://example.com>**bold** here");
  });

  it("peels mixed trailing suffix in correct order (_ then .)", () => {
    expect(
      normalizeSlackReplyMarkdown(getAppContext(), "https://example.com/foo_."),
    ).toBe("<https://example.com/foo>_.");
  });

  it("resumes URL wrapping after a fenced code block", () => {
    const input =
      "```python\nhttps://example.com/code**\n```\nhttps://example.com/outside**";
    expect(normalizeSlackReplyMarkdown(getAppContext(), input)).toBe(
      "```python\nhttps://example.com/code**\n```\n\n<https://example.com/outside>**",
    );
  });

  it("leaves provider-owned references unchanged without a plugin", () => {
    expect(
      normalizeSlackReplyMarkdown(
        getAppContext(),
        "opened getsentry/junior#1509 for review",
      ),
    ).toBe("opened getsentry/junior#1509 for review");
  });

  it("turns follow-up paragraphs in list items into bullets at every level", () => {
    const input = [
      "1. I checked the side effects:",
      "   - **Tag:** both change.",
      "   ",
      "   So you can have one or the other.",
      "2. First paragraph.",
      "",
      "   Second paragraph.",
      "3. Outer item:",
      "   - Inner intro:",
      "     - deep a",
      "",
      "     Inner follow-up.",
      "   - Inner sibling that",
      "     wraps onto two lines.",
      "4. Table item:",
      "",
      "   | a | b |",
      "   |---|---|",
      "   | 1 | 2 |",
      "",
      "Plain paragraph.",
      "",
      "    Indented text outside a list.",
    ].join("\n");

    expect(normalizeSlackReplyMarkdown(getAppContext(), input)).toBe(
      [
        "1. I checked the side effects:",
        "   - **Tag:** both change.",
        "",
        "   - So you can have one or the other.",
        "",
        "2. First paragraph.",
        "",
        "   - Second paragraph.",
        "",
        "3. Outer item:",
        "   - Inner intro:",
        "     - deep a",
        "",
        "     - Inner follow-up.",
        "",
        "   - Inner sibling that",
        "     wraps onto two lines.",
        "",
        "4. Table item:",
        "",
        "   | a | b |",
        "   |---|---|",
        "   | 1 | 2 |",
        "",
        "Plain paragraph.",
        "",
        "    Indented text outside a list.",
      ].join("\n"),
    );
  });
});

describe("splitSlackReplyText", () => {
  const max = slackOutputPolicy.maxInlineChars;

  it("keeps a reply that fits Slack limits in one post", () => {
    const text = Array.from({ length: 120 }, (_, i) => `- item ${i + 1}`).join(
      "\n",
    );

    expect(splitSlackReplyText(getAppContext(), text)).toEqual([text]);
  });

  it("splits long replies at line boundaries without markers", () => {
    const text = Array.from(
      { length: 1000 },
      (_, i) => `- item ${i + 1} of the reply`,
    ).join("\n");

    const chunks = splitSlackReplyText(getAppContext(), text);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.length <= max)).toBe(true);
    expect(chunks.join("\n")).toBe(text);
  });

  it("hard-splits text with no boundaries", () => {
    const text = "a".repeat(max + 1);
    const chunks = splitSlackReplyText(getAppContext(), text);

    expect(chunks).toHaveLength(2);
    expect(chunks.join("")).toBe(text);
  });

  it("closes and reopens code fences across posts", () => {
    const code = Array.from(
      { length: 300 },
      (_, i) => `const value${i + 1} = ${i + 1};`,
    ).join("\n");
    const chunks = splitSlackReplyText(
      getAppContext(),
      `\`\`\`ts\n${code}\n\`\`\``,
    );

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.endsWith("```")).toBe(true);
    expect(chunks[1]?.startsWith("```ts\n")).toBe(true);
    expect(chunks.every((chunk) => chunk.length <= max)).toBe(true);
  });
});

describe("ensureBlockSpacing", () => {
  it("inserts blank line between prose and list", () => {
    expect(ensureBlockSpacing("done.\n- #37\n- #38")).toBe(
      "done.\n\n- #37\n- #38",
    );
  });

  it("preserves existing blank line between prose and list", () => {
    expect(ensureBlockSpacing("done.\n\n- #37\n- #38")).toBe(
      "done.\n\n- #37\n- #38",
    );
  });

  it("keeps consecutive list items compact", () => {
    expect(ensureBlockSpacing("- #37\n- #38")).toBe("- #37\n- #38");
  });

  it("inserts blank line between prose lines", () => {
    expect(ensureBlockSpacing("sentence one.\nsentence two.")).toBe(
      "sentence one.\n\nsentence two.",
    );
  });

  it("preserves code block contents", () => {
    const input = "text\n```\ncode\ncode\n```\ntext";
    const result = ensureBlockSpacing(input);
    expect(result).toBe("text\n\n```\ncode\ncode\n```\n\ntext");
  });

  it("preserves already-spaced blocks", () => {
    expect(ensureBlockSpacing("a\n\nb")).toBe("a\n\nb");
  });

  it("inserts blank lines around list block within prose", () => {
    expect(ensureBlockSpacing("done:\n* a\n* b\nfin.")).toBe(
      "done:\n\n* a\n* b\n\nfin.",
    );
  });

  it("handles ordered list items", () => {
    expect(ensureBlockSpacing("intro\n1. first\n2. second\nend")).toBe(
      "intro\n\n1. first\n2. second\n\nend",
    );
  });

  it("handles bullet list with •", () => {
    expect(ensureBlockSpacing("intro\n• a\n• b")).toBe("intro\n\n• a\n• b");
  });
});
