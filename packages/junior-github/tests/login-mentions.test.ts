import { describe, expect, it } from "vitest";
import { githubPlugin } from "../src/plugin.js";

const hook = githubPlugin().hooks?.formatMarkdown;
const format = (text: string, mentions: Record<string, string> = {}) =>
  hook?.({
    config: {},
    mention: ({ handle }) => mentions[handle],
    text,
  });

describe("GitHub login mentions", () => {
  it("mentions known people by their GitHub login", () => {
    expect(
      format("@BYK and @ada_acme reviewed, cc @octocat", {
        BYK: "<@U123>",
        ada_acme: "<@U456>",
      }),
    ).toBe("<@U123> and <@U456> reviewed, cc @octocat");
  });

  it("does not mention logins in code, links, quotes, emails, or packages", () => {
    const text = [
      "> Draft: cc @byk",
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
