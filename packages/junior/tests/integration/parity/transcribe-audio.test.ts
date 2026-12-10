// transcribeAudio on each engine: the model gets a timed transcript of a
// Slack audio file, which the transcription model reads from a signed
// storage URL. A long transcript is saved in the Sandbox, a file that is not
// audio fails as a tool error, and the signed URL stays out of a failed
// call's error.
import { describe, expect, it } from "vitest";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { useS3AttachmentStorage } from "../../fixtures/s3-attachment-storage";
import { TEST_BOT_USER_ID } from "../../fixtures/slack/factories/ids";
import { queueSlackPrivateFileDownload } from "../../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";
const AUDIO = "audio bytes";

/** A Slack file of a message event, as Slack sends it. */
function slackFile(id: string, name: string, mimetype: string) {
  const url = `https://files.slack.com/files-pri/T123-${id}/${name}`;
  return {
    id,
    name,
    mimetype,
    size: AUDIO.length,
    filetype: name.split(".").at(-1),
    url_private: url,
    url_private_download: url,
  };
}

/** The attachment id that a model request gives for `filename`. */
function attachmentId(prompt: AgentPrompt, filename: string): string {
  const text = messageTexts(prompt).join("\n");
  const start = text.indexOf(filename);
  const id = /attachment_id: (\S+)/.exec(text.slice(start))?.[1];
  if (start < 0 || !id) throw new Error(`No attachment id for ${filename}`);
  return id;
}

/** The model transcribes the attachment of `filename`. */
const transcribe = (filename: string): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: (prompt) => ({
        tool_name: "transcribeAudio",
        arguments: {
          attachment_id: attachmentId(prompt, filename),
        },
      }),
    },
  ],
});

/** A person mentions Junior with these Slack files, which Junior stores. */
async function mentionWithFiles(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  files: Array<ReturnType<typeof slackFile>>,
) {
  for (const _file of files) queueSlackPrivateFileDownload({ body: AUDIO });
  const message = {
    user: "U0TEST",
    text: `<@${TEST_BOT_USER_ID}> transcribe these`,
    channel: "C0TEST",
    ts: fixture.slackTs(THREAD_TS),
    event_ts: fixture.slackTs(THREAD_TS),
    files,
  };
  await fixture.slackEvent({ ...message, type: "app_mention" });
  await fixture.slackEvent({
    ...message,
    type: "message",
    channel_type: "channel",
  });
  await fixture.drain();
}

const results = (fixture: Awaited<ReturnType<typeof createEngineFixture>>) =>
  fixture.model
    .agentPrompts()
    .slice(1)
    .map((prompt) => String(toolResults(prompt)[0]));

describe.each(ENGINES)(
  "transcribeAudio on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:transcribe-audio", () => {
      it("gives the model a timed transcript that the model read from a signed URL, and saves it in the Sandbox", async () => {
        const bucketUrl = await useS3AttachmentStorage();
        const fixture = await createEngineFixture({ engine });
        fixture.model.transcribe({ text: "Okay so nothing. Agreed." });
        fixture.model.reply(transcribe("standup.m4a"), "Done.");

        await mentionWithFiles(fixture, [
          slackFile("F0AUDIO", "standup.m4a", "audio/mp4"),
        ]);

        const [result] = results(fixture);
        const lines = ["[00:00.0] Okay so nothing.", "[00:00.3] Agreed."].join(
          "\n",
        );
        const parsed = JSON.parse(result!) as Record<string, unknown>;
        expect(parsed).toEqual({
          duration_seconds: 0.5,
          language: "en",
          transcript: lines,
          transcript_path: expect.stringMatching(
            /^\.junior\/attachments\/.+\.transcript\.txt$/,
          ),
        });
        expect(
          String(
            await fixture.sandbox.readFile(String(parsed["transcript_path"])),
          ),
        ).toBe(`${lines}\n`);
        // The model reads the file from storage. The request has no bytes.
        const requests = fixture.model.transcriptionRequests();
        expect(requests).toHaveLength(1);
        const sourceUrl = new URL(
          requests[0]!.providerOptions.elevenlabs.sourceUrl,
        );
        expect(requests[0]!.audio).toBe("");
        expect(sourceUrl.href.startsWith(`${bucketUrl}/`)).toBe(true);
        expect(sourceUrl.searchParams.get("X-Amz-Signature")).toBeTruthy();
        expect(sourceUrl.searchParams.get("X-Amz-Expires")).toBe("300");
        expect(result).not.toContain(
          sourceUrl.searchParams.get("X-Amz-Signature"),
        );
      });

      it("saves a long transcript in the Sandbox and gives the model the first lines that fit", async () => {
        await useS3AttachmentStorage();
        const fixture = await createEngineFixture({ engine });
        fixture.model.transcribe({
          text: Array.from(
            { length: 3000 },
            (_, index) => `Point ${index} was made.`,
          ).join(" "),
        });
        fixture.model.reply(transcribe("all-hands.m4a"), "Done.");

        await mentionWithFiles(fixture, [
          slackFile("F0LONG", "all-hands.m4a", "audio/mp4"),
        ]);

        const parsed = JSON.parse(results(fixture)[0]!) as {
          transcript: string;
          transcript_path: string;
          truncated?: boolean;
        };
        const saved = String(
          await fixture.sandbox.readFile(parsed.transcript_path),
        )
          .trimEnd()
          .split("\n");
        expect(saved).toHaveLength(3000);
        expect(saved.at(-1)).toBe("[00:00.5] Point 2999 was made.");
        expect(parsed.truncated).toBe(true);
        const inline = parsed.transcript.split("\n");
        expect(inline.length).toBeLessThan(3000);
        expect(inline).toEqual(saved.slice(0, inline.length));
      });

      it("fails a file that is not audio, and keeps the signed URL out of a failed transcription's error", async () => {
        await useS3AttachmentStorage();
        const fixture = await createEngineFixture({ engine });
        fixture.model.transcribe({
          error: (request) =>
            `Failed to download the file from ${request.providerOptions.elevenlabs.sourceUrl} (bad_request)`,
        });
        fixture.model.reply(
          transcribe("notes.pdf"),
          transcribe("standup.m4a"),
          "Done.",
        );

        await mentionWithFiles(fixture, [
          slackFile("F0PDF", "notes.pdf", "application/pdf"),
          slackFile("F0AUDIO", "standup.m4a", "audio/mp4"),
        ]);

        const [notAudio, failed] = results(fixture);
        expect(notAudio).toBe(
          "This attachment is application/pdf, not audio or video. Use loadAttachment to read other files.",
        );
        const requests = fixture.model.transcriptionRequests();
        expect(requests).toHaveLength(1);
        const signedUrl = requests[0]!.providerOptions.elevenlabs.sourceUrl;
        const signature = new URL(signedUrl).searchParams.get(
          "X-Amz-Signature",
        );
        expect(signature).toBeTruthy();
        expect(failed).toBeTruthy();
        expect(failed).not.toContain(signedUrl);
        expect(failed).not.toContain(signature);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
      });
    });
  },
);
