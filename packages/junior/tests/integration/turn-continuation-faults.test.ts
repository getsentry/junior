// Main's Turn when one of its own writes fails: the faults hit the app's real
// state store and database, and the test reads only what people see.
import { describe, expect, it, vi } from "vitest";
import type { AppState } from "@/chat/state/adapter";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { failFirstEventInsert } from "../fixtures/event-insert-fault";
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

  it("answers a steering message once in a Turn of its own when the running Turn cannot save it", async () => {
    await failFirstEventInsert(
      testApp().sql,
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
