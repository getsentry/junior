import { createHash } from "node:crypto";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ATTACHMENT_TOO_LARGE_MESSAGE } from "@/chat/attachments/download";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import { MAX_EAGER_SLACK_FILE_BYTES } from "@/turn-steps/vision-context";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { filesInfoOk } from "../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../fixtures/slack/factories/ids";
import {
  getCapturedSlackApiCalls,
  getCapturedSlackFileDownloadCalls,
  queueSlackApiError,
  queueSlackApiResponse,
  queueSlackPrivateFileDownload,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";
const DOT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const DOT_URL = "http://8.8.8.8/images/dot.png";
const PDF_TEXT = "%PDF-1.4 incident report";
const STANDUP = "standup video bytes";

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
const STANDUP_FILE = slackFile({
  id: "F0STANDUP",
  name: "standup.mp4",
  mimetype: "video/mp4",
  size: MAX_EAGER_SLACK_FILE_BYTES + 1,
});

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

const attachmentCall = (name: string): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name,
      arguments: (prompt: AgentPrompt) => ({
        attachment_id: /attachment_id"?: ?"?(\w+)/.exec(
          messageTexts(prompt).join("\n"),
        )?.[1],
      }),
    },
  ],
});
const loadAttachment = attachmentCall("loadAttachment");

interface ToolResult {
  content: string;
  isError: boolean;
}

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

describe("sandbox files", { timeout: 60_000 }, () => {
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
      const fixture = await createEngineFixture();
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

  describe("tools-guardian:view-image-attachment", () => {
    it("shows a stored image to the model without a Sandbox", async () => {
      const fixture = await createEngineFixture();
      for (const _copy of ["model input", "stored file"]) {
        queueSlackPrivateFileDownload({
          body: new Blob([new Uint8Array(DOT_PNG)]).stream(),
        });
      }
      fixture.model.reply(attachmentCall("viewImage"), "A dot.");

      await mentionWithFile(
        fixture,
        slackFile({
          id: "F0DOT",
          name: "dot.png",
          mimetype: "image/png",
          size: DOT_PNG.byteLength,
        }),
      );
      await fixture.drain();

      expect(
        JSON.stringify(fixture.model.agentPrompts()[1]?.messages.at(-1)),
      ).toContain(DOT_PNG.toString("base64"));
      expect(fixture.sandbox.created()).toBe(0);
    });
  });

  describe("tools-guardian:load-attachment", () => {
    it("restores a stored attachment into the Sandbox", async () => {
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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
