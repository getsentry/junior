import { describe, expect, it } from "vitest";
import { slackOutputPolicy, splitSlackReplyText } from "@/chat/slack/output";
import {
  ensureBlockSpacing,
  normalizeSlackReplyMarkdown,
} from "@/chat/slack/reply-markdown";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("normalizeSlackReplyMarkdown", () => {
  it("normalizes line endings and block spacing for Slack replies", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "one\r\n- item a\n- item b\r\n\r\ntwo   ",
      ),
    ).toBe("one\n\n- item a\n- item b\n\ntwo");
  });

  it("wraps a bare URL adjacent to bold markers — the core bug", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "**PR is up: https://github.com/getsentry/sentry-docs/pull/18263**",
      ),
    ).toBe(
      "**PR is up: <https://github.com/getsentry/sentry-docs/pull/18263>**",
    );
  });

  it("does not convert CommonMark bold — markdown_text renders it natively", () => {
    expect(normalizeSlackReplyMarkdown(testApp(), "**bold text**")).toBe(
      "**bold text**",
    );
  });

  it("wraps a standalone bare URL", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "See https://example.com for details.",
      ),
    ).toBe("See <https://example.com> for details.");
  });

  it("turns a bare Slack user ID into a mention outside code", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "thanks @U0ALICE01 and <@U0BOB0001>; not `@U0CODE001`, @URGENT, or me@U0MAIL001.com",
      ),
    ).toBe(
      "thanks <@U0ALICE01> and <@U0BOB0001>; not `@U0CODE001`, @URGENT, or me@U0MAIL001.com",
    );
  });

  it("does not double-wrap an already-explicit Slack link", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "<https://example.com>"),
    ).toBe("<https://example.com>");
  });

  it("does not double-wrap an existing labeled Slack link", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "<https://example.com|label>"),
    ).toBe("<https://example.com|label>");
  });

  it("preserves URL inside inline code", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "`https://example.com/*`"),
    ).toBe("`https://example.com/*`");
  });

  it("preserves URL inside a fenced code block", () => {
    const input = "before\n```\nhttps://example.com/*\n```\nafter";
    expect(normalizeSlackReplyMarkdown(testApp(), input)).toBe(
      "before\n\n```\nhttps://example.com/*\n```\n\nafter",
    );
  });

  it("preserves a Markdown link without converting it", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "[PR](https://github.com/org/repo/pull/1)",
      ),
    ).toBe("[PR](https://github.com/org/repo/pull/1)");
  });

  it("peels trailing sentence punctuation outside the URL", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "See https://example.com/foo."),
    ).toBe("See <https://example.com/foo>.");
  });

  it("preserves balanced parentheses inside a URL", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "See https://en.wikipedia.org/wiki/Foo_(bar) for info.",
      ),
    ).toBe("See <https://en.wikipedia.org/wiki/Foo_(bar)> for info.");
  });

  it("preserves URL query strings and fragments", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "https://example.com/search?q=foo&bar=1#section",
      ),
    ).toBe("<https://example.com/search?q=foo&bar=1#section>");
  });

  it("preserves URLs with underscores", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "https://example.com/foo_bar/baz"),
    ).toBe("<https://example.com/foo_bar/baz>");
  });

  it("preserves a Markdown link whose URL contains balanced parentheses", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "[wiki](https://en.wikipedia.org/wiki/Foo_(bar))",
      ),
    ).toBe("[wiki](https://en.wikipedia.org/wiki/Foo_(bar))");
  });

  it("peels an enclosing closing parenthesis outside a bare URL", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "(https://example.com/foo)"),
    ).toBe("(<https://example.com/foo>)");
  });

  it("stops URL scan at pipe to prevent Slack link label spoofing", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "https://evil.com|trusted.com"),
    ).toBe("<https://evil.com>|trusted.com");
  });

  it("stops URL scan at * so glued emphasis markers stay outside", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
        "see https://example.com**bold** here",
      ),
    ).toBe("see <https://example.com>**bold** here");
  });

  it("peels mixed trailing suffix in correct order (_ then .)", () => {
    expect(
      normalizeSlackReplyMarkdown(testApp(), "https://example.com/foo_."),
    ).toBe("<https://example.com/foo>_.");
  });

  it("resumes URL wrapping after a fenced code block", () => {
    const input =
      "```python\nhttps://example.com/code**\n```\nhttps://example.com/outside**";
    expect(normalizeSlackReplyMarkdown(testApp(), input)).toBe(
      "```python\nhttps://example.com/code**\n```\n\n<https://example.com/outside>**",
    );
  });

  it("keeps a code sample that contains a code fence", () => {
    const sample = "````md\n```js\nconst a = 1;\n\n\nconst b = 2;\n```\n````";

    expect(normalizeSlackReplyMarkdown(testApp(), sample)).toBe(sample);
  });

  it("leaves provider-owned references unchanged without a plugin", () => {
    expect(
      normalizeSlackReplyMarkdown(
        testApp(),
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

    expect(normalizeSlackReplyMarkdown(testApp(), input)).toBe(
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

    expect(splitSlackReplyText(testApp(), text)).toEqual([text]);
  });

  it("splits long replies at line boundaries without markers", () => {
    const text = Array.from(
      { length: 1000 },
      (_, i) => `- item ${i + 1} of the reply`,
    ).join("\n");

    expect(splitSlackReplyText(testApp(), text).join("\n")).toBe(text);
  });

  it("splits a code line that is longer than a post", () => {
    const line = JSON.stringify(
      Array.from({ length: 400 }, (_, id) => ({ id, name: `item ${id}` })),
    );
    const chunks = splitSlackReplyText(
      testApp(),
      `Here is the data:\n\n\`\`\`json\n${line}\n\`\`\``,
    );

    expect(chunks[0]).toBe("Here is the data:");
    expect(
      chunks
        .slice(1)
        .map((chunk) => /^```json\n(.+)\n```$/.exec(chunk)?.[1])
        .join(""),
    ).toBe(line);
  });

  it("keeps all text, code indentation and the size limit in any reply", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const text = randomReply(seed);
      const normalized = normalizeSlackReplyMarkdown(testApp(), text);
      const chunks = splitSlackReplyText(testApp(), text);

      expect(
        chunks.filter(
          (chunk) => chunk.length > max || /\p{Surrogate}/u.test(chunk),
        ),
        `seed ${seed}`,
      ).toEqual([]);
      expect(readBlocks(chunks), `seed ${seed}`).toEqual(readBlocks([text]));
      expect(
        normalizeSlackReplyMarkdown(testApp(), normalized),
        `seed ${seed}`,
      ).toBe(normalized);
    }
  });
});

function randomReply(seed: number): string {
  let state = seed;
  const pick = (count: number) => {
    state = (state * 48271) % 2147483647;
    return state % count;
  };
  const blocks = Array.from({ length: 1 + pick(6) }, () => {
    const lines = Array.from({ length: 1 + pick(120) }, () =>
      ["word ", "x", "😀"][pick(3)]!.repeat(1 + pick(pick(20) ? 60 : 6000)),
    );
    if (pick(2)) return lines.join("\n");
    const fence = ["```", "````", "~~~"][pick(3)]!;
    const code = lines.map((line) =>
      pick(5) ? `${" ".repeat(pick(9))}${line.trimEnd()}` : "",
    );
    return `${fence}ts\n${code.join("\n")}\n${fence}`;
  });
  return blocks.join("\n\n");
}

function readBlocks(posts: string[]): { code: string; prose: string } {
  let code = "";
  let prose = "";
  for (const post of posts) {
    let fence: string | undefined;
    for (const line of post.split("\n")) {
      if (fence ? line === fence : /^(`{3,}|~{3,})ts$/.test(line)) {
        fence = fence ? undefined : line.slice(0, -2);
      } else if (fence) {
        code += line;
      } else {
        prose += line.replaceAll(" ", "");
      }
    }
  }
  return { code, prose };
}

describe("ensureBlockSpacing", () => {
  it("inserts blank line between prose and list", () => {
    expect(ensureBlockSpacing("done.\n- #37\n- #38")).toBe(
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
