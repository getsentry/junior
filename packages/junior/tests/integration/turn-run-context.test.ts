import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../fixtures/engine";
import { useLogRecords } from "../fixtures/logging";
import { useSentryCapture } from "../fixtures/sentry";

// Instrumentation: each engine gives a Turn's spans, and the work after it,
// main's run context (TELEMETRY.md). The step spans' context of a core Turn
// is in turn-failure-capture.test.ts.

const testApp = useAppContext();
const { spans } = useSentryCapture();
const records = useLogRecords();
const THREAD_TS = "1712345.000100";

// The Turn's agent, Turn and model spans, which name what started it.
const TRIGGER_OPS = ["gen_ai.invoke_agent", "chat.turn", "gen_ai.chat"];

/** Each trigger span op of a Conversation, with its trigger attributes. */
const triggerSpans = (conversationId: string) =>
  new Set(
    spans
      .filter(
        (span) =>
          span.attributes?.["gen_ai.conversation.id"] === conversationId &&
          TRIGGER_OPS.includes(String(span.attributes?.["sentry.op"])) &&
          // Side calls, such as the title, run after the Turn.
          span.attributes?.["gen_ai.prompt.name"] === undefined,
      )
      .map((span) =>
        JSON.stringify([
          span.attributes?.["sentry.op"],
          span.attributes?.["app.turn.source_kind"],
          span.attributes?.["app.event.event_type"],
        ]),
      ),
  );

const expectedTrigger = (sourceKind: string, eventType?: string) =>
  new Set(TRIGGER_OPS.map((op) => JSON.stringify([op, sourceKind, eventType])));

describe.each(ENGINES)(
  "the run context of a Turn on %s",
  { timeout: 60_000 },
  (engine) => {
    it("gives the Turn's spans and the work after it the Conversation's root and requester", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Done.");

      await fixture.mention({ text: "Say done.", ts: THREAD_TS });
      await fixture.drain();

      const conversationId = fixture.conversationId(THREAD_TS);
      const context = {
        "gen_ai.conversation.id": conversationId,
        "app.conversation.root_id": conversationId,
        "app.turn.engine": engine,
        "app.platform": "slack",
        "user.id": expect.any(String),
      };
      const ops = [
        "gen_ai.invoke_agent",
        "chat.turn",
        "chat.reply",
        "plugin.task",
      ];
      const runSpans = spans.filter((span) =>
        ops.includes(String(span.attributes?.["sentry.op"])),
      );
      expect(
        new Set(runSpans.map((span) => span.attributes?.["sentry.op"])),
      ).toEqual(new Set(ops));
      for (const span of runSpans) {
        expect(span.attributes).toMatchObject(context);
      }
      // The title's model call runs after the Turn.
      expect(spans).toContainEqual(
        expect.objectContaining({
          attributes: expect.objectContaining({
            ...context,
            "sentry.op": "gen_ai.chat",
            "gen_ai.request.model": testApp().config.bot.fastModelId,
          }),
        }),
      );
      expect(
        records.filter(
          (record) => record.eventName === "conversation.visibility.defaulted",
        ),
      ).toEqual([]);
    });

    it("names what started the Turn on its spans and model calls", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Done.");
      await fixture.mention({ text: "Say done.", ts: THREAD_TS });
      await fixture.drain();
      const conversationId = fixture.conversationId(THREAD_TS);
      expect(triggerSpans(conversationId)).toEqual(expectedTrigger("slack"));

      spans.length = 0;
      fixture.model.reply("Checked.");
      await fixture.timerFires({ conversationId, intent: "Check again." });
      // Events wait for more Events before their Turn starts.
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      expect(triggerSpans(conversationId)).toEqual(
        expectedTrigger("event", "timer.fired"),
      );
    });

    it("names the Automation that started a run on its model calls", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply({
        text: "",
        toolCalls: [{ name: "reply", arguments: { text: "Standup time." } }],
      });

      await fixture.scheduledRunDue("Post the standup reminder.");
      await fixture.drain();

      // A run's Conversation id is `agent-dispatch:<dispatch_id>`.
      const runSpans = spans.filter(
        (span) =>
          String(span.attributes?.["gen_ai.conversation.id"]).startsWith(
            "agent-dispatch:",
          ) &&
          TRIGGER_OPS.includes(String(span.attributes?.["sentry.op"])) &&
          span.attributes?.["gen_ai.prompt.name"] === undefined,
      );
      expect(runSpans.map((span) => span.attributes?.["sentry.op"])).toContain(
        "gen_ai.chat",
      );
      expect(
        new Set(
          runSpans.map((span) => span.attributes?.["app.turn.source_kind"]),
        ),
      ).toEqual(new Set(["scheduled_automation"]));
    });
  },
);
