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
  it("prefers the Junior dashboard when enabled", () => {
    process.env["SENTRY_DSN"] = "https://public@o450000.ingest.sentry.io/12345";
    process.env["SENTRY_ORG_SLUG"] = "acme";

    expect(
      appendGitHubFooter(
        "PR body",
        threadId,
        "https://junior.example.com/conversations/slack%3AC123%3A1712345.0001",
      ),
    ).toContain(
      "[View Session](https://junior.example.com/conversations/slack%3AC123%3A1712345.0001) [[Sentry]](https://acme.sentry.io/explore/conversations/slack%3AC123%3A1712345.0001/?project=12345)",
    );
  });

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

  it("falls back to Sentry when the dashboard is disabled", () => {
    process.env["SENTRY_DSN"] = "https://public@o450000.ingest.sentry.io/12345";
    process.env["SENTRY_ORG_SLUG"] = "acme";

    expect(appendGitHubFooter("PR body", threadId)).toContain(
      "[View Session in Sentry](https://acme.sentry.io/explore/conversations/slack%3AC123%3A1712345.0001/?project=12345)",
    );
  });

  it("omits the footer when neither dashboard nor Sentry is enabled", () => {
    delete process.env["SENTRY_DSN"];
    delete process.env["SENTRY_ORG_SLUG"];

    expect(appendGitHubFooter("PR body", threadId)).toBe("PR body");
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
