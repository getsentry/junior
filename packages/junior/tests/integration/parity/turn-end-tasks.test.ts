// The work after a Turn ends, on each engine: the Conversation's title, the
// plugin session tasks and the Conversation's metadata.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { modelCalls } from "../../fixtures/ai-emulator";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { useSentryCapture } from "../../fixtures/sentry";
import { sessionTaskPlugin } from "../../fixtures/session-task-plugin";

const THREAD_TS = "1712345.000900";
const sentry = useSentryCapture();

/** The attributes of the span that wrote the Conversation title. */
function titleSpan() {
  return sentry.spans.find(
    (span) =>
      span.attributes?.["gen_ai.prompt.name"] === "junior.conversation_title",
  )?.attributes;
}

describe.each(ENGINES)(
  "Turn end tasks on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:reader-metadata-task", () => {
      it("runs the session tasks and writes the summary after a Turn", async () => {
        const { plugin, runs } = sessionTaskPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply("The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();

        const conversationId = fixture.conversationId(THREAD_TS);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({
          threadId: conversationId,
          actor: { platform: "slack", userName: "testuser" },
          source: { kind: "slack", threadTs: fixture.slackTs(THREAD_TS) },
          transcript: [
            {
              role: "user",
              text: "is the deploy done?",
              provenance: { authority: "instruction" },
              isRunActor: true,
            },
            { role: "assistant", text: "The deploy finished." },
          ],
        });
        const metadata = await fixture.conversationMetadata(conversationId);
        expect(metadata?.summary).toBeTruthy();
        // Each step after the Turn runs once its input is written, so none
        // is handed back to the queue to try again.
        expect(fixture.coreQueueRetries()).toBe(0);
      });
    });

    describe("delivery:plugin-session-tasks-after-turn", () => {
      it("runs each plugin task with no payload after a Turn, and no started task", async () => {
        const ran: string[] = [];
        const plugin = defineJuniorPlugin({
          manifest: {
            name: "session-tasks",
            displayName: "Session Tasks",
            description: "Records which tasks ran.",
          },
          tasks: {
            checks: {
              run() {
                ran.push("checks");
              },
            },
            records: {
              run() {
                ran.push("records");
              },
            },
            started: {
              payload: z.object({ id: z.string() }),
              run() {
                ran.push("started");
              },
            },
          },
        });
        const fixture = await createEngineFixture({
          engine,
          plugins: [plugin],
        });
        fixture.model.reply("The deploy finished.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();

        const conversationId = fixture.conversationId(THREAD_TS);
        expect([...ran].sort()).toEqual(["checks", "records"]);
        const metadata = await fixture.conversationMetadata(conversationId);
        expect(metadata?.summary).toBeTruthy();
      });
    });

    describe("delivery:conversation-title", () => {
      it("titles a Conversation once, after its first Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("The deploy finished.", "The canary is green.");
        await fixture.mention({ text: "is the deploy done?", ts: THREAD_TS });
        await fixture.drain();
        const conversationId = fixture.conversationId(THREAD_TS);
        const first = await fixture.conversationMetadata(conversationId);

        await fixture.threadMessage({
          text: "and the canary?",
          ts: "1712345.000901",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(first?.title).toBeTruthy();
        expect(
          (await fixture.conversationMetadata(conversationId))?.title,
        ).toBe(first?.title);
        // A public Conversation's title span records content.
        expect(titleSpan()).toMatchObject({
          "app.conversation.privacy": "public",
          "gen_ai.input.messages": expect.any(String),
        });
      });

      it("titles a web Conversation from a paste that went in as a file", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");
        const conversationId = await fixture.webMessage({
          text: "",
          files: [
            {
              filename: "pasted-text.txt",
              contentType: "text/plain",
              body: "\nRename the deploy queue topic\nsecond line",
            },
          ],
        });
        await fixture.drain();

        expect(
          (await fixture.conversationMetadata(conversationId))?.title,
        ).toBeTruthy();
        const prompts = (await modelCalls()).flatMap((call) =>
          call.messages.flatMap((message) =>
            message.parts.map((part) => part.text ?? ""),
          ),
        );
        expect(prompts).toContainEqual(
          expect.stringContaining(
            "First user message: Rename the deploy queue topic\nsecond line",
          ),
        );
      });

      it("keeps a private Conversation's title span free of content", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("The deploy finished.");
        await fixture.directMessage({
          text: "is the deploy done?",
          ts: THREAD_TS,
        });
        await fixture.drain();

        expect(titleSpan()?.["app.conversation.privacy"]).toBe("private");
        expect(titleSpan()?.["gen_ai.input.messages"]).toBeUndefined();
        expect(titleSpan()?.["gen_ai.output.messages"]).toBeUndefined();
      });
    });
  },
);
