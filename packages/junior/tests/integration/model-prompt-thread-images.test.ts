import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  messageTexts,
  TEXT_ONLY_MODEL,
  type AgentPrompt,
  type AgentStep,
} from "../fixtures/ai-gateway";
import { threadDetailReportSchema } from "@/threads/schema/thread";
import { createEngineFixture } from "../fixtures/engine";
import { filesInfoOk } from "../fixtures/slack/factories/api";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_USER_ID,
} from "../fixtures/slack/factories/ids";
import {
  getCapturedSlackFileDownloadCalls,
  queueSlackApiResponse,
  queueSlackPrivateFileDownload,
} from "../msw/handlers/slack-api";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const THREAD_TS = "1712345.000100";
const IMAGE_TS = "1712345.000200";
const SECOND_MENTION_TS = "1712345.000300";
const LISTED_CHART =
  /<attachment>\nfilename: chart\.png\nmedia_type: image\/png\nattachment_id: (\w+)\n\s*<\/attachment>/;

function slackFile(id: string, name: string, mimetype: string) {
  const url = `https://files.slack.com/files-pri/T123-${id}/${name}`;
  return {
    id,
    name,
    mimetype,
    size: 90,
    url_private: url,
    url_private_download: url,
  };
}

const CHART = slackFile("F0CHART", "chart.png", "image/png");
const SPEC = slackFile("F0SPEC", "spec.pdf", "application/pdf");

async function serveChart(): Promise<void> {
  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#00f" },
  })
    .png()
    .toBuffer();
  queueSlackApiResponse("files.info", {
    body: filesInfoOk({
      fileId: CHART.id,
      size: png.byteLength,
      urlPrivate: CHART.url_private,
    }),
  });
  queueSlackPrivateFileDownload({
    body: new Blob([new Uint8Array(png)]).stream(),
  });
}

function promptText(prompt: AgentPrompt | undefined): string {
  return prompt ? messageTexts(prompt).join("\n") : "";
}

const openChart: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "viewImage",
      arguments: (prompt: AgentPrompt) => ({
        attachment_id: LISTED_CHART.exec(promptText(prompt))?.[1],
      }),
    },
  ],
};

async function postInThread(
  fixture: Fixture,
  files: Array<Record<string, unknown>>,
): Promise<void> {
  await fixture.mention({ text: "first request", ts: THREAD_TS });
  await fixture.drain();
  await fixture.threadMessage({
    text: "here they are",
    ts: IMAGE_TS,
    threadTs: THREAD_TS,
    files,
  });
}

async function askInThread(fixture: Fixture): Promise<void> {
  await fixture.mention({
    text: "what does it show?",
    ts: SECOND_MENTION_TS,
    threadTs: THREAD_TS,
  });
  await fixture.drain();
}

async function transcriptFiles(fixture: Fixture) {
  const threadId = encodeURIComponent(fixture.threadId(THREAD_TS));
  const response = await fixture.webRequest(`/api/threads/${threadId}`, {});
  const { events } = threadDetailReportSchema.parse(await response.json());
  return events.flatMap(({ data }) =>
    data.type === "message"
      ? (data.attachments ?? []).map(({ filename, pending }) => ({
          filename,
          pending: pending === true,
        }))
      : [],
  );
}

describe("Slack thread files", { timeout: 30_000 }, () => {
  describe("model-prompt:thread-files", () => {
    it("lists the files of an untagged message, and downloads an image only when the model opens it", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("First reply.", openChart, "A blue square.");

      await postInThread(fixture, [CHART, SPEC]);
      expect(await transcriptFiles(fixture)).toEqual([
        { filename: "chart.png", pending: true },
        { filename: "spec.pdf", pending: true },
      ]);
      expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
      await serveChart();
      await askInThread(fixture);

      const prompts = fixture.model.agentPrompts();
      expect(promptText(prompts[1])).toMatch(LISTED_CHART);
      expect(promptText(prompts[1])).toMatch(
        /filename: spec\.pdf\nmedia_type: application\/pdf\nattachment_id: \w+/,
      );
      expect(JSON.stringify(prompts[2]?.messages.at(-1))).toContain(
        '"type":"image"',
      );
      expect(fixture.model.visionPrompts()).toEqual([]);
      expect(getCapturedSlackFileDownloadCalls()).toHaveLength(1);
      expect(fixture.sandbox.created()).toBe(0);
      expect(await transcriptFiles(fixture)).toEqual([
        { filename: "chart.png", pending: false },
        { filename: "spec.pdf", pending: true },
      ]);
    });

    it("lists the file of a message from before Junior joined", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Looking.");

      await fixture.threadMessage({
        text: "",
        ts: THREAD_TS,
        threadTs: THREAD_TS,
        files: [CHART],
      });
      await askInThread(fixture);

      const text = promptText(fixture.model.agentPrompts()[0]);
      expect(text).toContain("[non-text message]");
      expect(text).toMatch(LISTED_CHART);
    });

    it("counts a file that it cannot open", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("First reply.", "Second reply.");
      const { size: _size, ...unsized } = CHART;

      await postInThread(fixture, [unsized]);
      await askInThread(fixture);

      const text = promptText(fixture.model.agentPrompts()[1]);
      expect(text).toContain("Attachments that you cannot open: 1");
      expect(text).not.toContain("<attachment>");
    });

    it("tells a model that reads no images that it cannot view them", async () => {
      vi.stubEnv("AI_MODEL", TEXT_ONLY_MODEL);
      const fixture = await createEngineFixture();
      fixture.model.reply("First reply.", "Second reply.");

      await postInThread(fixture, [CHART]);
      await askInThread(fixture);

      const text = promptText(fixture.model.agentPrompts()[1]);
      expect(text).toMatch(LISTED_CHART);
      expect(text).toContain("You cannot view images here");
      expect(text).not.toContain("with viewImage");
      expect(fixture.model.visionPrompts()).toEqual([]);
    });

    it("stores the bytes of a listed file that a later mention sends", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("First reply.", "Second reply.");

      await postInThread(fixture, [CHART]);
      await serveChart();
      const message = {
        user: TEST_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> look at this`,
        channel: TEST_CHANNEL_ID,
        ts: fixture.slackTs(SECOND_MENTION_TS),
        event_ts: fixture.slackTs(SECOND_MENTION_TS),
        thread_ts: fixture.slackTs(THREAD_TS),
        files: [CHART],
      };
      await fixture.slackEvent({ ...message, type: "app_mention" });
      await fixture.drain();

      expect(await transcriptFiles(fixture)).toEqual([
        { filename: "chart.png", pending: false },
        { filename: "chart.png", pending: false },
      ]);
    });
  });
});
