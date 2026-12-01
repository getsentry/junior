import { describe, expect, it } from "vitest";
import { parseMarkdown } from "chat";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack/message/content";

const FULL_URL =
  "https://evals.sentry.dev/run/536be3d5-76e9-4d2c-b172-9756b5b4e6fc";
const TRUNCATED_LABEL = "evals.sentry.dev/run/…";

describe("parseContent", () => {
  it("prefers canonical formatted text", () => {
    expect(
      parseContent({
        attachments: [],
        text: `inspect ${TRUNCATED_LABEL}`,
        formatted: parseMarkdown(`inspect [${TRUNCATED_LABEL}](${FULL_URL})`),
        raw: {},
      }).text,
    ).toBe(`inspect [${TRUNCATED_LABEL}](${FULL_URL})`);
  });

  it("falls back to plain text when formatted content is empty", () => {
    expect(
      parseContent({
        attachments: [],
        text: "synthetic message",
        formatted: { type: "root", children: [] },
        raw: {},
      }).text,
    ).toBe("synthetic message");
  });

  it("falls back to raw blocks when the SDK has no text", () => {
    const content = parseContent({
      attachments: [],
      formatted: { type: "root", children: [] },
      raw: {
        blocks: [
          {
            type: "section",
            text: { type: "plain_text", text: "Visible block text" },
          },
        ],
      },
      text: "",
    });

    expect(content.text).toBe("Visible block text");
  });

  it("returns combined text and attachment presence", () => {
    const content = parseContent({
      attachments: [],
      formatted: { type: "root", children: [] },
      raw: {
        attachments: [{ fallback: "Alert fired" }],
      },
      text: "Investigate",
    });

    expect(content).toEqual({
      authoredAttachmentText: "[attachment] Alert fired",
      hasAttachments: true,
      linkPreviewText: "",
      text: "Investigate\n[attachment] Alert fired",
      topLevelText: "Investigate",
    });
  });

  it("keeps an app's own attachments as the author's text and splits off link previews", () => {
    const content = parseContent({
      attachments: [],
      formatted: { type: "root", children: [] },
      raw: {
        attachments: [
          { fallback: "Alert fired" },
          { from_url: "https://example.com/a", title: "Link A" },
          { original_url: "https://example.com/b", title: "Link B" },
          { is_msg_unfurl: true, text: "Unfurled message" },
          { is_share: true, text: "Shared message" },
          { is_app_unfurl: true, text: "App unfurl" },
        ],
      },
      text: "",
    });

    expect(replaceTopLevelText(content, "")).toBe("[attachment] Alert fired");
    expect(content.linkPreviewText).toBe(
      [
        "[attachment] Link A",
        "[attachment] Link B",
        "[attachment] Unfurled message",
        "[attachment] Shared message",
        "[attachment] App unfurl",
      ].join("\n"),
    );
  });

  it("keeps Slack mentions as tokens and converts the rest of the mrkdwn", () => {
    const adapter = createJuniorSlackAdapter({
      botToken: "xoxb-test",
      signingSecret: "test-secret",
    });
    const message = adapter.parseMessage({
      channel: "C123",
      text: "*thanks* <@U0ALICE01> for the fix in <#C0ENG0001|eng_ops> and <#C0OPS0001>",
      ts: "1712345.000100",
      type: "message",
      user: "U0ALICE01",
    });

    expect(parseContent(message).text).toBe(
      "**thanks** <@U0ALICE01> for the fix in <#C0ENG0001|eng_ops> and <#C0OPS0001>",
    );
  });
});
