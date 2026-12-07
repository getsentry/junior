// The files of a Slack message reach the model on each engine: stored files
// get main's loadAttachment note, a file that cannot be downloaded or is over
// the file limit gets main's note in its place, and a message with files and
// no text still runs a Turn.
import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import { MAX_EAGER_SLACK_FILE_BYTES } from "@/chat/slack/vision-context";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  TEST_BOT_USER_ID,
  TEST_CHANNEL_ID,
  TEST_DM_CHANNEL_ID,
  TEST_USER_ID,
} from "../../fixtures/slack/factories/ids";
import {
  getCapturedSlackFileDownloadCalls,
  queueSlackPrivateFileDownload,
} from "../../msw/handlers/slack-api";

const PDF_TEXT = "%PDF-1.4 incident report";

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

describe.each(ENGINES)("input files on %s", { timeout: 30_000 }, (engine) => {
  describe("intake:slack-input-content", () => {
    it("gives a mention's text and stored file to the model with main's loadAttachment note", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Read it.");
      queueSlackPrivateFileDownload({ body: PDF_TEXT });
      const message = {
        user: TEST_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> summarize this`,
        channel: TEST_CHANNEL_ID,
        ts: "1712345.000100",
        event_ts: "1712345.000100",
        files: [PDF_FILE],
      };

      await fixture.slackEvent({ ...message, type: "app_mention" });
      await fixture.slackEvent({
        ...message,
        type: "message",
        channel_type: "channel",
      });
      await fixture.drain();

      const texts = messageTexts(fixture.model.agentPrompts()[0]!).join("\n");
      expect(texts).toMatch(/<current-instruction [^>]*>\nsummarize this\n/);
      expect(texts).toContain("incident.pdf");
      expect(texts).toContain(
        "Use loadAttachment with this id to access the original file.",
      );
    });
  });

  describe("intake:slack-redelivery-dedupe", () => {
    it("adds the files of a later message copy to the mention copy that has none", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Read it.");
      queueSlackPrivateFileDownload({ body: PDF_TEXT });
      const message = {
        user: TEST_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> summarize this`,
        channel: TEST_CHANNEL_ID,
        ts: "1712345.000150",
        event_ts: "1712345.000150",
      };

      // Slack sends both copies at once, so both arrive before a worker
      // takes the mention.
      await fixture.together(async () => {
        await fixture.slackEvent({ ...message, type: "app_mention" });
        await fixture.slackEvent({
          ...message,
          type: "message",
          channel_type: "channel",
          files: [PDF_FILE],
        });
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(1);
      expect(messageTexts(prompts[0]!).join("\n")).toContain("incident.pdf");
    });
  });

  describe("intake:slack-attachment-only-message", () => {
    it("runs a Turn for a direct message with a file and no text", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Got the file.");
      queueSlackPrivateFileDownload({ body: PDF_TEXT });

      await fixture.slackEvent({
        user: TEST_USER_ID,
        text: "",
        channel: TEST_DM_CHANNEL_ID,
        ts: "1712345.000200",
        event_ts: "1712345.000200",
        type: "message",
        channel_type: "im",
        files: [PDF_FILE],
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(1);
      expect(messageTexts(prompts[0]!).join("\n")).toContain("incident.pdf");
    });
  });

  describe("files that cannot be read", () => {
    it("tells the model that a Slack image could not be downloaded", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("No image.");
      // The thread's image summary and the input's attachment each try it.
      queueSlackPrivateFileDownload({ status: 500, body: "boom" });
      queueSlackPrivateFileDownload({ status: 500, body: "boom" });
      const message = {
        user: TEST_USER_ID,
        text: `<@${TEST_BOT_USER_ID}> what is in this chart?`,
        channel: TEST_CHANNEL_ID,
        ts: "1712345.000300",
        event_ts: "1712345.000300",
        files: [
          slackFile({
            id: "F0PNG",
            name: "chart.png",
            mimetype: "image/png",
            size: 68,
          }),
        ],
      };

      await fixture.slackEvent({ ...message, type: "app_mention" });
      await fixture.slackEvent({
        ...message,
        type: "message",
        channel_type: "channel",
      });
      await fixture.drain();

      const texts = messageTexts(fixture.model.agentPrompts()[0]!).join("\n");
      expect(texts).toContain("chart.png");
      expect(texts).toContain("you could not download its content from Slack");
    });

    describe("intake:slack-file-limits", () => {
      it("tells the model that a Slack file over the file limit was not downloaded", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Too big.");
        const message = {
          user: TEST_USER_ID,
          text: `<@${TEST_BOT_USER_ID}> read this dump`,
          channel: TEST_CHANNEL_ID,
          ts: "1712345.000400",
          event_ts: "1712345.000400",
          files: [
            slackFile({
              id: "F0BIG",
              name: "heap.bin",
              mimetype: "application/octet-stream",
              size: MAX_ATTACHMENT_BYTES + 1,
            }),
          ],
        };

        await fixture.slackEvent({ ...message, type: "app_mention" });
        await fixture.slackEvent({
          ...message,
          type: "message",
          channel_type: "channel",
        });
        await fixture.drain();

        const texts = messageTexts(fixture.model.agentPrompts()[0]!).join("\n");
        expect(texts).toContain("heap.bin");
        expect(texts).toContain(
          "so it was not downloaded and you cannot open it",
        );
        expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
      });

      it("records a Slack file over the eager limit without downloading it, and gives the model its id", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Noted.");
        const message = {
          user: TEST_USER_ID,
          text: `<@${TEST_BOT_USER_ID}> watch the standup`,
          channel: TEST_CHANNEL_ID,
          ts: "1712345.000500",
          event_ts: "1712345.000500",
          files: [
            slackFile({
              id: "F0RECORDING",
              name: "standup.mp4",
              mimetype: "video/mp4",
              size: MAX_EAGER_SLACK_FILE_BYTES + 1,
            }),
          ],
        };

        await fixture.slackEvent({ ...message, type: "app_mention" });
        await fixture.slackEvent({
          ...message,
          type: "message",
          channel_type: "channel",
        });
        await fixture.drain();

        const texts = messageTexts(fixture.model.agentPrompts()[0]!).join("\n");
        expect(texts).toContain("standup.mp4");
        expect(texts).toMatch(/attachment_id: \S+/);
        expect(getCapturedSlackFileDownloadCalls()).toEqual([]);
      });
    });
  });
});
