// Main's Turn when one of its own writes fails: the faults hit the app's real
// state store and database, and the test reads only what people see.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppState } from "@/chat/state/adapter";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  createEngineFixture,
  type ConversationEvent,
} from "../fixtures/engine";

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";
const ASK = "check the deploy";
const STEER = "actually check the other service";

const turnEnds = (events: ConversationEvent[]) =>
  events.flatMap((event) =>
    event.type === "turn_completed"
      ? [`${event.payload["turnId"]}:${event.payload["outcome"]}`]
      : event.type === "turn_failed"
        ? [`${event.payload["turnId"]}:failed`]
        : [],
  );

/** Main's Turn id for the message with Slack ts label `label`. */
const turnId = (
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  label: string,
) => `turn_${fixture.slackTs(label).replace(".", "_")}`;

/** Make `state.set` throw for the writes that `fails` picks. */
function failStateWrites(
  state: AppState,
  fails: (key: string, value: unknown) => boolean,
) {
  const set = state.set.bind(state);
  vi.spyOn(state, "set").mockImplementation(async (key, value, ttlMs) => {
    if (fails(key, value)) throw new Error("storage unavailable");
    await set(key, value, ttlMs);
  });
}

/**
 * Make the database refuse to save the first Conversation event that matches
 * `condition`, an SQL test on the new row.
 */
async function failFirstEventInsert(condition: string) {
  const sql = testApp().sql;
  // A sequence keeps its count when the failed insert rolls back.
  await sql.query(`create sequence fail_event_insert_count`);
  await sql.query(
    `create function fail_event_insert() returns trigger language plpgsql as $$ begin if nextval('fail_event_insert_count') = 1 then raise exception 'event write failed'; end if; return new; end $$`,
  );
  await sql.query(
    `create trigger fail_event_insert before insert on junior_conversation_events for each row when (${condition}) execute function fail_event_insert()`,
  );
  onTestFinished(async () => {
    await sql.query(
      `drop trigger fail_event_insert on junior_conversation_events`,
    );
    await sql.query(`drop function fail_event_insert()`);
    await sql.query(`drop sequence fail_event_insert_count`);
  });
}

describe("Main's Turn after a failed write", { timeout: 60_000 }, () => {
  it("fails the Turn when it cannot save where it stopped at its time limit", async () => {
    const fixture = await createEngineFixture({
      engine: "main",
      limits: { turnTimeoutMs: 1_000 },
    });
    failStateWrites(
      fixture.state,
      (key, value) =>
        key.includes("turn_cursor") &&
        (value as { state?: string }).state === "paused",
    );
    fixture.model.reply(heldReply("Late reply."));

    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await fixture.drain();

    expect(fixture.model.agentRequests()).toBe(1);
    expect(fixture.slackPosts(THREAD_TS)).not.toContain("Late reply.");
    expect(
      turnEnds(await fixture.events(fixture.conversationId(THREAD_TS))),
    ).toEqual([`${turnId(fixture, THREAD_TS)}:failed`]);
  });

  it("answers when its tool activity event cannot be saved", async () => {
    await failFirstEventInsert(`new.type = 'tool_execution_started'`);
    const fixture = await createEngineFixture({ engine: "main" });
    fixture.model.reply(
      { text: "", toolCalls: [{ name: "systemTime", arguments: {} }] },
      "Checked.",
    );

    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await fixture.drain();

    expect(fixture.slackPosts(THREAD_TS)).toEqual(["Checked."]);
    const events = await fixture.events(fixture.conversationId(THREAD_TS));
    expect(events.map((event) => event.type)).not.toContain(
      "tool_execution_started",
    );
    expect(turnEnds(events)).toEqual([`${turnId(fixture, THREAD_TS)}:success`]);
  });

  it("answers a steering message once in a Turn of its own when the running Turn cannot save it", async () => {
    await failFirstEventInsert(
      `new.type = 'user_message' and new.payload::text like '%${STEER}%'`,
    );
    const fixture = await createEngineFixture({ engine: "main" });
    const step = heldReply({
      text: "",
      toolCalls: [{ name: "systemTime", arguments: {} }],
    });
    fixture.model.reply(step, "Checked the other service.");

    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await step.requested;
    await fixture.mention({
      text: STEER,
      ts: "1712345.000200",
      threadTs: THREAD_TS,
    });
    step.release();
    await fixture.drain();

    expect(fixture.model.agentRequests()).toBe(2);
    expect(
      messageTexts(fixture.model.agentPrompts()[1]!).join("\n").split(STEER),
    ).toHaveLength(2);
    expect(fixture.slackPosts(THREAD_TS)).toEqual([
      "Checked the other service.",
    ]);
    expect(
      turnEnds(await fixture.events(fixture.conversationId(THREAD_TS))),
    ).toContain(`${turnId(fixture, "1712345.000200")}:success`);
  });

  it("sends the prompt once when the first input acknowledgement cannot be saved", async () => {
    const fixture = await createEngineFixture({ engine: "main" });
    let turnSaved = false;
    let failed = false;
    // The acknowledgement drops the input from the pending messages that the
    // Conversation's record keeps, after the Turn saved its prompt.
    failStateWrites(fixture.state, (key, value) => {
      if (key.includes("turn_cursor")) turnSaved = true;
      const pending = (value as { execution?: { pendingMessages?: unknown[] } })
        .execution?.pendingMessages;
      if (failed || !turnSaved || pending?.length !== 0) return false;
      failed = true;
      return true;
    });
    fixture.model.reply("Here is the deploy status.");

    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await fixture.drain();

    expect(failed).toBe(true);
    expect(fixture.model.agentRequests()).toBe(1);
    expect(
      messageTexts(fixture.model.agentPrompts()[0]!).join("\n").split(ASK),
    ).toHaveLength(2);
    expect(fixture.slackPosts(THREAD_TS)).toEqual([
      "Here is the deploy status.",
    ]);
  });
});
