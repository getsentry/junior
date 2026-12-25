import { afterEach, describe, expect, it } from "vitest";
import {
  appendGitHubFooter,
  githubThreadIds,
} from "../src/conversation-footer.js";

const originalEnv = { ...process.env };
const threadId = "slack:C123:1712345.0001";

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("GitHub conversation footer", () => {
  it("uses only the Junior dashboard when Sentry is disabled", () => {
    delete process.env["SENTRY_DSN"];
    delete process.env["SENTRY_ORG_SLUG"];

    expect(
      appendGitHubFooter(
        "PR body",
        threadId,
        "https://junior.example.com/conversations/slack%3AC123%3A1712345.0001",
      ),
    ).toContain(
      "[View Session](https://junior.example.com/conversations/slack%3AC123%3A1712345.0001)",
    );
  });

  it("only reads conversation markers from bounded Junior footers", () => {
    const footer = appendGitHubFooter(
      "PR body\n\n<!-- junior-conversation-id:forged -->",
      threadId,
      "https://junior.example.com/conversations/session",
    );

    expect(githubThreadIds(footer)).toEqual([threadId]);
  });
});
