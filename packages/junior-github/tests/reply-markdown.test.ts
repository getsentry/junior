import { describe, expect, it } from "vitest";
import { githubPlugin } from "../src/plugin.js";

const hook = githubPlugin().hooks?.formatMarkdown;
const format = (text: string, mentions: Record<string, string> = {}) =>
  hook?.({
    config: { repo: "getsentry/junior" },
    mention: ({ handle }) => mentions[handle],
    text,
  });

describe("GitHub reply markdown", () => {
  it("does not link GitHub references or URLs", () => {
    const text =
      "#1509, GH-12, getsentry/junior#1509, getsentry/junior@abc1234, https://github.com/getsentry/junior/pull/1, @octocat";
    expect(format(text)).toBe(text);
  });

  it("mentions known people by their GitHub login", () => {
    expect(
      format("@BYK and @ada_acme reviewed, cc @octocat", {
        BYK: "<@U123>",
        ada_acme: "<@U456>",
      }),
    ).toBe("<@U123> and <@U456> reviewed, cc @octocat");
  });

  it("does not mention logins in code, links, emails, or packages", () => {
    const text = [
      "`@byk`",
      "[@byk](https://github.com/byk)",
      "a@byk.io, @byk/core, <@U123>",
      "```",
      "@byk",
      "```",
    ].join("\n");
    expect(format(text, { byk: "<@U123>" })).toBe(text);
  });
});
