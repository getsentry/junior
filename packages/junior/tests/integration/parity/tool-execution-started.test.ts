// The start of each tool call, on each engine: the host writes it before the
// call's result, so the dashboard shows the running call. A failed write does
// not stop the Turn.
import { describe, expect, it } from "vitest";
import { useAppContext } from "../../fixtures/app-context";
import { failFirstEventInsert } from "../../fixtures/event-insert-fault";
import {
  createEngineFixture,
  ENGINES,
  type ConversationEvent,
} from "../../fixtures/engine";

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";
const CHECK_TIME = {
  text: "",
  toolCalls: [{ name: "systemTime", arguments: {} }],
};

/** The tool starts and tool results, as `type:toolName`, in event order. */
function toolEvents(events: ConversationEvent[]) {
  return events.flatMap((event) =>
    event.type === "tool_execution_started" || event.type === "tool_result"
      ? [`${event.type}:${String(event.payload["toolName"])}`]
      : [],
  );
}

describe.each(ENGINES)("tool starts on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:tool-execution-started", () => {
    it("writes a call's start once, before its result", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(CHECK_TIME, "Checked.");

      await fixture.mention({ text: "What time is it?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(toolEvents(events)).toEqual([
        "tool_execution_started:systemTime",
        "tool_result:systemTime",
      ]);
    });

    it("writes the start of each call that a batch check refuses", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            { name: "systemTime", arguments: {} },
            { name: "noReply", arguments: {} },
          ],
        },
        "Checked.",
      );

      await fixture.mention({ text: "What time is it?", ts: THREAD_TS });
      await fixture.drain();

      const events = toolEvents(
        await fixture.events(fixture.conversationId(THREAD_TS)),
      );
      // Core finishes a parallel batch's calls in any order.
      expect(events.slice(0, 2).sort()).toEqual([
        "tool_execution_started:noReply",
        "tool_execution_started:systemTime",
      ]);
      expect(events.slice(2)).toEqual([
        "tool_result:systemTime",
        "tool_result:noReply",
      ]);
    });

    it("answers when a call's start cannot be saved", async () => {
      await failFirstEventInsert(
        testApp().sql,
        `new.type = 'tool_execution_started'`,
      );
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(CHECK_TIME, "Checked.");

      await fixture.mention({ text: "What time is it?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Checked."]);
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(toolEvents(events)).toEqual(["tool_result:systemTime"]);
    });
  });

  describe("tools-guardian:tool-call-events", () => {
    it("writes a start and a result for each call, also one that the checks refuse", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        // Not in the tool list, then arguments that do not match the schema.
        { text: "", toolCalls: [{ name: "listSpaces", arguments: {} }] },
        CHECK_TIME,
        {
          text: "",
          toolCalls: [{ name: "systemTime", arguments: { timezone: 5 } }],
        },
        "Checked.",
      );

      await fixture.mention({ text: "What time is it?", ts: THREAD_TS });
      await fixture.drain();

      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(toolEvents(events)).toEqual([
        "tool_execution_started:listSpaces",
        "tool_result:listSpaces",
        "tool_execution_started:systemTime",
        "tool_result:systemTime",
        "tool_execution_started:systemTime",
        "tool_result:systemTime",
      ]);
    });
  });
});
