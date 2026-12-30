import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { useLogRecords } from "../fixtures/logging";
import { useSentryCapture } from "../fixtures/sentry";

const testApp = useAppContext();
const { spans } = useSentryCapture();
const records = useLogRecords();
const THREAD_TS = "1712345.000100";

const TRIGGER_OPS = ["gen_ai.invoke_agent", "chat.turn", "gen_ai.chat"];

const triggerSpans = (threadId: string) =>
  new Set(
    spans
      .filter(
        (span) =>
          span.attributes?.["gen_ai.conversation.id"] === threadId &&
          TRIGGER_OPS.includes(String(span.attributes?.["sentry.op"])) &&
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

describe("the run context of a Turn", { timeout: 60_000 }, () => {
  it("gives the Turn's spans and the work after it the Conversation's root and requester", async () => {
    const fixture = await createEngineFixture();
    fixture.model.reply("Done.");

    await fixture.mention({ text: "Say done.", ts: THREAD_TS });
    await fixture.drain();

    const threadId = fixture.threadId(THREAD_TS);
    const context = {
      "gen_ai.conversation.id": threadId,
      "gen_ai.conversation.tree": threadId,
      "app.conversation.root_id": threadId,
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

  it("gives a child agent's spans the path from the root Conversation", async () => {
    const fixture = await createEngineFixture();
    const startAgent = (task: string) => ({
      text: "",
      toolCalls: [{ name: "startAgent", arguments: { task } }],
    });
    fixture.model.reply(startAgent("CHILD-TASK."), "Started.", "Noted.");
    fixture.model.replyIn(
      "CHILD-TASK",
      startAgent("GRANDCHILD-WORK."),
      "Started.",
      "Noted.",
    );
    fixture.model.replyIn("GRANDCHILD-WORK", "Done.");

    await fixture.mention({ text: "delegate", ts: THREAD_TS });
    await fixture.drain();

    const rootId = fixture.threadId(THREAD_TS);
    const trees = (op: string) =>
      new Map(
        spans
          .filter((span) => span.attributes?.["sentry.op"] === op)
          .map((span) => [
            String(span.attributes?.["gen_ai.conversation.tree"]),
            span.attributes,
          ]),
      );
    const runs = trees("gen_ai.invoke_agent");
    const paths = [...runs.keys()].map((tree) => tree.split("~"));
    const deepest = paths.find((path) => path.length === 3) ?? [];
    expect(deepest[0]).toBe(rootId);
    expect(new Set(runs.keys())).toEqual(
      new Set([1, 2, 3].map((depth) => deepest.slice(0, depth).join("~"))),
    );
    expect(new Set(trees("chat.turn").keys())).toEqual(new Set(runs.keys()));
    for (const [tree, attributes] of runs) {
      expect(attributes).toMatchObject({
        "gen_ai.conversation.id": tree.split("~").at(-1),
        "app.conversation.root_id": rootId,
      });
    }
  });

  it("names what started the Turn on its spans and model calls", async () => {
    const fixture = await createEngineFixture();
    fixture.model.reply("Done.");
    await fixture.mention({ text: "Say done.", ts: THREAD_TS });
    await fixture.drain();
    const threadId = fixture.threadId(THREAD_TS);
    expect(triggerSpans(threadId)).toEqual(expectedTrigger("slack"));

    spans.length = 0;
    fixture.model.reply("Checked.");
    await fixture.timerFires({
      threadId,
      intent: "Check again.",
    });
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();

    expect(triggerSpans(threadId)).toEqual(
      expectedTrigger("event", "timer.fired"),
    );
  });

  it("names the Automation that started a run on its model calls", async () => {
    const fixture = await createEngineFixture();
    fixture.model.reply({
      text: "",
      toolCalls: [{ name: "reply", arguments: { text: "Standup time." } }],
    });

    await fixture.scheduledRunDue("Post the standup reminder.");
    await fixture.drain();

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
});
