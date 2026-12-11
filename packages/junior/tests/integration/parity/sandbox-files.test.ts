// Files that tools put in the Sandbox on each engine: a fetched image under
// its content hash, and a person's attachment that loadAttachment restores.
import { createHash } from "node:crypto";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ATTACHMENT_TOO_LARGE_MESSAGE } from "@/chat/attachments/download";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import { MAX_EAGER_SLACK_FILE_BYTES } from "@/chat/slack/vision-context";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { filesInfoOk } from "../../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import {
  getCapturedSlackApiCalls,
  getCapturedSlackFileDownloadCalls,
  queueSlackApiError,
  queueSlackApiResponse,
  queueSlackPrivateFileDownload,
} from "../../msw/handlers/slack-api";
import { mswServer } from "../../msw/server";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";
// A 1x1 PNG.
const DOT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
// A public address, so webFetch resolves no hostname.
const DOT_URL = "http://8.8.8.8/images/dot.png";
const PDF_TEXT = "%PDF-1.4 incident report";
const STANDUP = "standup video bytes";

/** A Slack file of a message event, as Slack sends it. */
function slackFile(args: {
  id: string;
  name: string;
  mimetype: string;
  size: number;
}) {
  const url = `https://files.slack.com/files-pri/T123-${args.id}/${args.name}`;
  return {
    ...args,
    filetype: args.name.split(".").at(-1),
    url_private: url,
    url_private_download: url,
  };
}

const PDF_FILE = slackFile({
  id: "F0PDF",
  name: "incident.pdf",
  mimetype: "application/pdf",
  size: PDF_TEXT.length,
});
// Over the eager limit, so intake records it and loadAttachment downloads it.
const STANDUP_FILE = slackFile({
  id: "F0STANDUP",
  name: "standup.mp4",
  mimetype: "video/mp4",
  size: MAX_EAGER_SLACK_FILE_BYTES + 1,
});

/** A mention in a new thread that carries `file`, as Slack sends it. */
async function mentionWithFile(
  fixture: Fixture,
  file: ReturnType<typeof slackFile>,
): Promise<void> {
  const message = {
    user: TEST_USER_ID,
    text: `<@${TEST_BOT_USER_ID}> open the file`,
    channel: TEST_CHANNEL_ID,
    ts: THREAD_TS,
    event_ts: THREAD_TS,
    files: [file],
  };
  await fixture.slackEvent({ ...message, type: "app_mention" });
  await fixture.slackEvent({
    ...message,
    type: "message",
    channel_type: "channel",
  });
}

/** A loadAttachment call for the attachment id that the first request shows. */
const loadAttachment: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "loadAttachment",
      arguments: (prompt: AgentPrompt) => ({
        attachment_id: /attachment_id: (\S+)/.exec(
          messageTexts(prompt).join("\n"),
        )?.[1],
      }),
    },
  ],
};

interface ToolResult {
  content: string;
  isError: boolean;
}

/** The tool results that the model read, in order. */
function toolResults(prompts: readonly AgentPrompt[]): ToolResult[] {
  return prompts.flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) =>
      block["type"] === "tool_result"
        ? [
            {
              content: String(block["content"]),
              isError: block["is_error"] === true,
            },
          ]
        : [],
    );
  });
}

describe.each(ENGINES)("sandbox files on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:generated-files-saved", () => {
    it("writes a fetched image under its content hash with its name, and returns the path", async () => {
      mswServer.use(
        http.get(
          DOT_URL,
          () =>
            new HttpResponse(DOT_PNG, {
              headers: { "content-type": "image/png" },
            }),
        ),
      );
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [{ name: "webFetch", arguments: { url: DOT_URL } }],
        },
        "Done.",
      );

      await fixture.mention({ text: "Fetch the dot.", ts: THREAD_TS });
      await fixture.drain();

      const hash = createHash("sha256")
        .update(DOT_PNG)
        .digest("hex")
        .slice(0, 12);
      const path = `/tmp/jr/gen/${hash}/dot.png`;
      const [result] = toolResults(fixture.model.agentPrompts());
      expect(JSON.parse(result!.content)).toMatchObject({
        url: DOT_URL,
        images: [
          {
            path,
            filename: "dot.png",
            mime_type: "image/png",
            bytes: DOT_PNG.byteLength,
          },
        ],
      });
      expect((await fixture.sandbox.readFile(path))?.equals(DOT_PNG)).toBe(
        true,
      );
    });
  });

  describe("tools-guardian:load-attachment", () => {
    it("restores a stored attachment into the Sandbox", async () => {
      const fixture = await createEngineFixture({ engine });
      queueSlackPrivateFileDownload({ body: PDF_TEXT });
      fixture.model.reply(loadAttachment, "Read it.");

      await mentionWithFile(fixture, PDF_FILE);
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts());
      const loaded = JSON.parse(result!.content) as { path: string };
      expect(loaded).toMatchObject({
        bytes: PDF_TEXT.length,
        filename: "incident.pdf",
        mime_type: "application/pdf",
        path: expect.stringMatching(
          /^\.junior\/attachments\/.+\/incident\.pdf$/,
        ),
      });
      expect(String(await fixture.sandbox.readFile(loaded.path))).toBe(
        PDF_TEXT,
      );
    });

    it("downloads a large Slack file on its first load and reads its stored copy after", async () => {
      const fixture = await createEngineFixture({ engine });
      queueSlackApiResponse("files.info", {
        body: filesInfoOk({
          fileId: STANDUP_FILE.id,
          size: STANDUP.length,
          urlPrivate: STANDUP_FILE.url_private,
        }),
      });
      queueSlackPrivateFileDownload({ body: STANDUP });
      fixture.model.reply(loadAttachment, loadAttachment, "Watched it.");

      await mentionWithFile(fixture, STANDUP_FILE);
      await fixture.drain();

      const [first, second] = toolResults(fixture.model.agentPrompts());
      expect(second).toEqual(first);
      const loaded = JSON.parse(first!.content) as { path: string };
      expect(loaded).toMatchObject({ bytes: STANDUP.length });
      expect(String(await fixture.sandbox.readFile(loaded.path))).toBe(STANDUP);
      expect(getCapturedSlackApiCalls("files.info")).toHaveLength(1);
      expect(getCapturedSlackFileDownloadCalls()).toEqual([
        expect.objectContaining({ url: STANDUP_FILE.url_private }),
      ]);
    });

    it("refuses a Slack file that grew over the file limit before it downloads it", async () => {
      const fixture = await createEngineFixture({ engine });
      queueSlackApiResponse("files.info", {
        body: filesInfoOk({
          fileId: STANDUP_FILE.id,
          size: MAX_ATTACHMENT_BYTES + 1,
          urlPrivate: STANDUP_FILE.url_private,
        }),
      });
      fixture.model.reply(loadAttachment, "Too big.");

      await mentionWithFile(fixture, STANDUP_FILE);
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        { content: ATTACHMENT_TOO_LARGE_MESSAGE, isError: true },
      ]);
      expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
      expect(fixture.sandbox.created()).toBe(0);
    });

    it("reports a deleted Slack file as a tool error", async () => {
      const fixture = await createEngineFixture({ engine });
      queueSlackApiError("files.info", { error: "file_not_found" });
      fixture.model.reply(loadAttachment, "It is gone.");

      await mentionWithFile(fixture, STANDUP_FILE);
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        {
          content:
            "standup.mp4 is no longer available: The Slack file was deleted, or this app can no longer access it.",
          isError: true,
        },
      ]);
      expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
      expect(fixture.sandbox.created()).toBe(0);
    });
  });
});
