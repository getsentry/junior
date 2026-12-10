// The prompt parts of a Turn's files on each engine: a stored file's
// loadAttachment pointer, an inline image, and the notice for images that
// the model cannot read.
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  messageTexts,
  TEXT_ONLY_MODEL,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import { queueSlackPrivateFileDownload } from "../../msw/handlers/slack-api";

const IMAGE_URL = "https://files.slack.com/files-pri/T123-F0CHART/chart.png";
const IMAGE_FILE = {
  id: "F0CHART",
  name: "chart.png",
  mimetype: "image/png",
  filetype: "png",
  size: 68,
  url_private: IMAGE_URL,
  url_private_download: IMAGE_URL,
};

/** An 8x8 red PNG. */
async function redPng() {
  return await sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 255, g: 0, b: 0 },
    },
  })
    .png()
    .toBuffer();
}

/** Each block of the last user message, with an image's data left out. */
function lastUserBlocks(prompt: AgentPrompt): Array<Record<string, unknown>> {
  const last = prompt.messages.filter(({ role }) => role === "user").at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.map((block) =>
    block["type"] === "image"
      ? { type: "image" }
      : { type: block["type"], text: block["text"] },
  );
}

const storedAttachment = (filename: string, mediaType: string) =>
  new RegExp(
    `^Stored attachment: \\{"attachment_id":"[^"]+","filename":"${filename}","media_type":"${mediaType.replace("/", "\\/")}"\\}\\. Use loadAttachment to access the original file\\.$`,
  );

/** The test user sends a direct message with the chart image. */
async function directMessageWithChart(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  ts: string,
  text: string,
) {
  await fixture.slackEvent({
    user: TEST_USER_ID,
    text,
    channel: TEST_DM_CHANNEL_ID,
    ts,
    event_ts: ts,
    type: "message",
    channel_type: "im",
    files: [IMAGE_FILE],
  });
}

describe.each(ENGINES)(
  "Model prompt attachments on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:attachment-prompt-parts", () => {
      it("gives a web message's image a loadAttachment pointer and an image part, and its text file a pointer", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("A red square and deploy notes.");

        await fixture.webMessage({
          text: "what are these?",
          files: [
            {
              filename: "red.png",
              contentType: "image/png",
              body: await redPng(),
            },
            {
              filename: "notes.txt",
              contentType: "text/plain",
              body: "deploy notes",
            },
          ],
        });
        await fixture.drain();

        const [, pointer, image, notes] = lastUserBlocks(
          fixture.model.agentPrompts()[0]!,
        );
        expect(pointer?.["text"]).toMatch(
          storedAttachment("red.png", "image/png"),
        );
        expect(image).toEqual({ type: "image" });
        expect(notes?.["text"]).toContain("filename: notes.txt");
        expect(notes?.["text"]).toContain(
          "Use loadAttachment with this id to access the original file.",
        );
      });

      it("gives a Slack direct message's image a loadAttachment pointer and an image part", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("A red square.");
        const png = await redPng();
        // The thread's image summary and the input's attachment each read it.
        queueSlackPrivateFileDownload({ body: new Blob([png]).stream() });
        queueSlackPrivateFileDownload({ body: new Blob([png]).stream() });

        await directMessageWithChart(
          fixture,
          "1712345.000100",
          "what is this?",
        );
        await fixture.drain();

        const blocks = lastUserBlocks(fixture.model.agentPrompts()[0]!);
        const at = blocks.findIndex(({ text }) =>
          storedAttachment("chart.png", "image/png").test(String(text)),
        );
        expect(at).toBeGreaterThan(0);
        expect(blocks[at + 1]).toEqual({ type: "image" });
      });
    });

    describe("model-prompt:omitted-image-notice", () => {
      it("tells a model that reads no images that the Slack images were left out, and keeps the notice in history", async () => {
        vi.stubEnv("AI_MODEL", TEXT_ONLY_MODEL);
        // The fast model would follow AI_MODEL.
        vi.stubEnv("AI_FAST_MODEL", "openai/gpt-6-luna");
        vi.stubEnv("AI_VISION_MODEL", "");
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("I cannot see images here.", "Still no image.");
        const png = await redPng();
        queueSlackPrivateFileDownload({ body: new Blob([png]).stream() });
        queueSlackPrivateFileDownload({ body: new Blob([png]).stream() });

        await directMessageWithChart(
          fixture,
          "1712345.000100",
          "what is this?",
        );
        await fixture.drain();
        await fixture.slackEvent({
          user: TEST_USER_ID,
          text: "and now?",
          channel: TEST_DM_CHANNEL_ID,
          ts: "1712345.000200",
          thread_ts: "1712345.000100",
          event_ts: "1712345.000200",
          type: "message",
          channel_type: "im",
        });
        await fixture.drain();

        const [first, next] = fixture.model.agentPrompts();
        expect(first?.model).toBe(TEXT_ONLY_MODEL);
        const notices = (prompt: AgentPrompt) =>
          messageTexts(prompt).filter((text) =>
            text.startsWith("<omitted-image-attachments>\ncount: 1\n"),
          );
        expect(notices(first!)).toHaveLength(1);
        expect(notices(first!)[0]).toContain(
          "Do not claim that no image was attached.",
        );
        expect(lastUserBlocks(first!)).not.toContainEqual({ type: "image" });
        // The next Turn's request replays the first input with its notice.
        expect(notices(next!)).toEqual(notices(first!));
      });
    });
  },
);
