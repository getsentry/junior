// The image summaries of a Slack thread: when a Turn starts, the vision
// model summarizes each thread image that has no summary yet, and the thread
// context shows the summary.
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  getCapturedSlackFileDownloadCalls,
  queueSlackPrivateFileDownload,
} from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const IMAGE_TS = "1712345.000200";
const SECOND_MENTION_TS = "1712345.000300";
const THIRD_MENTION_TS = "1712345.000400";
const SUMMARY = "A bar chart of checkout errors by hour.";
const IMAGE_URL = "https://files.slack.com/files-pri/T123-F0CHART/chart.png";
const IMAGE_FILE = {
  id: "F0CHART",
  name: "chart.png",
  mimetype: "image/png",
  filetype: "png",
  url_private: IMAGE_URL,
  url_private_download: IMAGE_URL,
};

/** Slack serves the chart image at the next file download. */
async function serveChart(): Promise<void> {
  const png = await sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 0, g: 0, b: 255 },
    },
  })
    .png()
    .toBuffer();
  queueSlackPrivateFileDownload({ body: new Blob([png]).stream() });
}

/** The thread context text of the agent model's request at `index`. */
function threadContext(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  index: number,
): string {
  const text = messageTexts(fixture.model.agentPrompts()[index]!).join("\n");
  return text
    .split("<thread-context")
    .slice(1)
    .map((block) => block.split("</thread-context>")[0]!)
    .join("\n");
}

/** A mention starts a thread, and a reply with no mention has the chart. */
async function postChartInThread(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
): Promise<void> {
  await fixture.mention({ text: "first request", ts: THREAD_TS });
  await fixture.drain();
  await fixture.threadMessage({
    text: "here is the chart",
    ts: IMAGE_TS,
    threadTs: THREAD_TS,
    files: [IMAGE_FILE],
  });
}

describe.each(ENGINES)(
  "Slack thread images on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("model-prompt:thread-image-summaries", () => {
      it("summarizes a thread image once and shows the summary in the thread context", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", "Second reply.", "Third reply.");
        fixture.model.describeImages(SUMMARY);
        await serveChart();

        await postChartInThread(fixture);
        await fixture.mention({
          text: "what does the chart show?",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        await fixture.mention({
          text: "and now?",
          ts: THIRD_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.model.visionPrompts()).toHaveLength(1);
        expect(getCapturedSlackFileDownloadCalls()).toHaveLength(1);
        expect(threadContext(fixture, 1)).toContain(
          `here is the chart [image context: ${SUMMARY}]`,
        );
        expect(fixture.model.agentPrompts()).toHaveLength(3);
      });

      it("summarizes nothing with no vision model, and still answers", async () => {
        vi.stubEnv("AI_VISION_MODEL", "");
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("First reply.", "Second reply.");

        await postChartInThread(fixture);
        await fixture.mention({
          text: "what does the chart show?",
          ts: SECOND_MENTION_TS,
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.model.visionPrompts()).toEqual([]);
        expect(threadContext(fixture, 1)).toContain("here is the chart");
        expect(threadContext(fixture, 1)).not.toContain("[image context:");
        expect(fixture.model.agentPrompts()).toHaveLength(2);
      });
    });
  },
);
