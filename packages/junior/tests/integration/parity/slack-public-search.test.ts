// Main's public Slack search runs with the action token of the mention that
// started the Turn, on each engine, and is disabled without one. Junior
// stores the token only as ciphertext.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { heldReply, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mswServer } from "../../msw/server";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";

const ACTION_TOKEN = "action-token-parity-1";
const NEXT_ACTION_TOKEN = "action-token-parity-2";
const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const LATER_TS = "1712345.000150";
const STOP_TS = "1712345.000300";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

/** The tool results in the prompt's last message. */
function toolResults(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

const searchSlack = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "slackPublicSearch",
        arguments: { query: "project gizmo" },
      },
    },
  ],
};

function queueSearchResult() {
  queueSlackApiResponse("assistant.search.context", {
    body: {
      ok: true,
      results: {
        messages: [
          {
            author_name: "Ada Lovelace",
            author_user_id: "U123",
            channel_id: "C123",
            channel_name: "announcements",
            message_ts: "1784000000.000100",
            content: "Project Gizmo shipped.",
            is_author_bot: false,
            permalink:
              "https://example.slack.com/archives/C123/p1784000000000100",
          },
        ],
      },
    },
  });
}

describe.each(ENGINES)(
  "public Slack search on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("tools-guardian:slack-public-search", () => {
      it("searches with the mention's action token", async () => {
        const fixture = await createEngineFixture({ engine });
        queueSearchResult();
        fixture.model.reply(searchSlack, "Done.");

        await fixture.mention({
          text: "Find project gizmo.",
          ts: THREAD_TS,
          actionToken: ACTION_TOKEN,
        });
        await fixture.drain();

        const calls = getCapturedSlackApiCalls("assistant.search.context");
        expect(calls.map(({ params }) => params["action_token"])).toEqual([
          ACTION_TOKEN,
        ]);
        const [result] = toolResults(fixture.model.agentPrompts()[1]!);
        expect(result).toMatchObject({ is_error: false });
        expect(String(result?.["content"])).toContain("Project Gizmo shipped.");
        // No tool result gives the model the token.
        expect(JSON.stringify(fixture.model.agentPrompts())).not.toContain(
          ACTION_TOKEN,
        );
      });

      it("is disabled with main's reason when the mention has no token", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(searchSlack, "Done.");

        await fixture.mention({ text: "Find project gizmo.", ts: THREAD_TS });
        await fixture.drain();

        expect(getCapturedSlackApiCalls("assistant.search.context")).toEqual(
          [],
        );
        const [result] = toolResults(fixture.model.agentPrompts()[1]!);
        expect(result).toMatchObject({ is_error: true });
        expect(String(result?.["content"])).toContain(
          "Slack gives a search token only for a new message or mention.",
        );
      });
    });

    describe("tools-guardian:slack-public-search-steering-token", () => {
      it("takes the token of the run's first message on main and of the newest input on core", async () => {
        const fixture = await createEngineFixture({ engine });
        queueSearchResult();
        const step = heldReply({
          text: "",
          toolCalls: [{ name: "systemTime", arguments: {} }],
        });
        fixture.model.reply(step, searchSlack, "Done.");

        await fixture.mention({
          text: "Find project gizmo.",
          ts: THREAD_TS,
          actionToken: ACTION_TOKEN,
        });
        await step.requested;
        // The person steers the running Turn with a new mention.
        await fixture.mention({
          text: "Only this week.",
          ts: NEXT_TS,
          threadTs: THREAD_TS,
          actionToken: NEXT_ACTION_TOKEN,
        });
        step.release();
        await fixture.drain();

        const calls = getCapturedSlackApiCalls("assistant.search.context");
        expect(calls.map(({ params }) => params["action_token"])).toEqual([
          engine === "core" ? NEXT_ACTION_TOKEN : ACTION_TOKEN,
        ]);
      });
    });
  },
);

// Every value that the run writes to the state adapter, as JSON.
function recordStateWrites(state: Fixture["state"]): string[] {
  const writes: string[] = [];
  for (const method of [
    "set",
    "setIfNotExists",
    "appendToList",
    "enqueue",
  ] as const) {
    const write = state[method].bind(state) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    vi.spyOn(state, method).mockImplementation((async (...args: unknown[]) => {
      writes.push(JSON.stringify(args.slice(1)));
      return await write(...args);
    }) as never);
  }
  return writes;
}

describe.each(ENGINES)(
  "Slack action token storage on %s",
  { timeout: 30_000 },
  (engine) => {
    it("stores the token of a mention and a thread message only as ciphertext", async () => {
      // Core holds a thread message with no mention while it decides.
      const fixture = await createEngineFixture({
        engine,
        experimental: { "passive-routing": true },
      });
      const writes = recordStateWrites(fixture.state);
      queueSearchResult();
      fixture.model.reply(searchSlack, "Done.");

      await fixture.mention({
        text: "Find project gizmo.",
        ts: THREAD_TS,
        actionToken: ACTION_TOKEN,
      });
      await fixture.drain();
      await fixture.threadMessage({
        text: "thanks",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
        actionToken: NEXT_ACTION_TOKEN,
      });
      await fixture.drain();

      const stored = writes.join("\n");
      expect(stored).toMatch(/jenc:v1:/);
      expect(stored).not.toContain(ACTION_TOKEN);
      expect(stored).not.toContain(NEXT_ACTION_TOKEN);
      const conversationId = fixture.conversationId(THREAD_TS);
      const events = JSON.stringify(await fixture.events(conversationId));
      expect(events).not.toContain(ACTION_TOKEN);
      expect(events).not.toContain(NEXT_ACTION_TOKEN);
    });
  },
);

describe("Slack action token storage on core", { timeout: 30_000 }, () => {
  it("keeps the ciphertext in the input's payload only while its Turn is open", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    queueSearchResult();
    const search = heldReply(searchSlack);
    fixture.model.reply(search, "Done.");

    await fixture.mention({
      text: "Find project gizmo.",
      ts: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    await search.requested;
    const conversationId = fixture.conversationId(THREAD_TS);
    const [open] = await fixture.turnInputs(conversationId);
    expect(open?.payload["turnScoped"]).toEqual({
      slackActionToken: expect.stringMatching(/^jenc:v1:/),
    });
    expect(JSON.stringify(open?.payload)).not.toContain(ACTION_TOKEN);
    search.release();
    await fixture.drain();

    const [ended] = await fixture.turnInputs(conversationId);
    expect(ended?.payload).not.toHaveProperty("turnScoped");
  });

  it("drops the ciphertext of an input that a stop drops before any Turn takes it", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply("Done.");
    await fixture.mention({ text: "Check the deploy.", ts: THREAD_TS });
    await fixture.drain();
    const conversationId = fixture.conversationId(THREAD_TS);
    // The queue keeps the next input's wake, so the input waits with no
    // Turn when the stop arrives.
    mswServer.use(
      http.post(/.*/, ({ request }) => {
        const key = request.headers.get("vqs-idempotency-key") ?? "";
        if (!key.startsWith(`wake:${conversationId}:`)) return undefined;
        return new HttpResponse(null, { status: 202 });
      }),
    );

    await fixture.mention({
      text: "Find project gizmo.",
      ts: NEXT_TS,
      threadTs: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    const waiting = (await fixture.turnInputs(conversationId))[1];
    expect(waiting?.payload["turnScoped"]).toEqual({
      slackActionToken: expect.stringMatching(/^jenc:v1:/),
    });
    await fixture.threadMessage({
      text: "stop",
      ts: STOP_TS,
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    const inputs = await fixture.turnInputs(conversationId);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.payload).not.toHaveProperty("turnScoped");
    expect(fixture.model.agentRequests()).toBe(1);
  });

  it("keeps the ciphertext of an input that a stop returns to wait", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.pinSlackTs(THREAD_TS, "1780001234.001000");
    fixture.pinSlackTs(LATER_TS, "1780001234.002000");
    fixture.pinSlackTs(NEXT_TS, "1780001234.003000");
    queueSearchResult();
    const reply = heldReply("Checking.");
    fixture.model.reply(reply, searchSlack, "Done.");
    await fixture.mention({ text: "Check the deploy.", ts: THREAD_TS });
    await reply.requested;
    // A mention sent after the stop joins the running Turn before the stop
    // arrives, so the stop returns it to wait for the next Turn.
    await fixture.mention({
      text: "Find project gizmo.",
      ts: NEXT_TS,
      threadTs: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    await fixture.threadMessage({
      text: "stop",
      ts: LATER_TS,
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    const calls = getCapturedSlackApiCalls("assistant.search.context");
    expect(calls.map(({ params }) => params["action_token"])).toEqual([
      ACTION_TOKEN,
    ]);
    const [result] = toolResults(fixture.model.agentPrompts().at(-1)!);
    expect(result).toMatchObject({ is_error: false });
    expect(String(result?.["content"])).toContain("Project Gizmo shipped.");
    const inputs = await fixture.turnInputs(fixture.conversationId(THREAD_TS));
    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.payload).not.toHaveProperty("turnScoped");
  });

  it("keeps the ciphertext of an input that a failed Turn hands back", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    queueSearchResult();
    const failing = heldReply({
      text: "",
      error: { status: 400, message: "Bad request" },
    });
    fixture.model.reply(failing, searchSlack, "Done.");
    await fixture.mention({ text: "Check the deploy.", ts: THREAD_TS });
    await failing.requested;
    // The mention joins the running Turn after its attempt began, so the
    // failed Turn hands it back to wait for the next Turn.
    await fixture.mention({
      text: "Find project gizmo.",
      ts: NEXT_TS,
      threadTs: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    failing.release();
    await fixture.drain();

    const conversationId = fixture.conversationId(THREAD_TS);
    const events = await fixture.events(conversationId);
    expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(
      1,
    );
    const calls = getCapturedSlackApiCalls("assistant.search.context");
    expect(calls.map(({ params }) => params["action_token"])).toEqual([
      ACTION_TOKEN,
    ]);
    const [result] = toolResults(fixture.model.agentPrompts().at(-1)!);
    expect(String(result?.["content"])).toContain("Project Gizmo shipped.");
    const inputs = await fixture.turnInputs(conversationId);
    expect(inputs[1]?.payload).not.toHaveProperty("turnScoped");
  });

  it("drops the ciphertext of an input that placement drops in a stop's millisecond", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    for (const [index, label] of [THREAD_TS, LATER_TS, NEXT_TS].entries()) {
      fixture.pinSlackTs(label, `1780001234.00000${index + 1}`);
    }
    const reply = heldReply("Checking.");
    fixture.model.reply(reply);
    await fixture.mention({ text: "Check the deploy.", ts: THREAD_TS });
    await reply.requested;
    await fixture.threadMessage({
      text: "stop",
      ts: LATER_TS,
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    // Core applies the stop in whole milliseconds, so placement drops a
    // mention sent 1 µs after it.
    await fixture.mention({
      text: "Find project gizmo.",
      ts: NEXT_TS,
      threadTs: THREAD_TS,
      actionToken: ACTION_TOKEN,
    });
    await fixture.drain();

    const conversationId = fixture.conversationId(THREAD_TS);
    const inputs = await fixture.turnInputs(conversationId);
    expect(inputs).toHaveLength(2);
    expect(inputs[1]?.payload).not.toHaveProperty("turnScoped");
    const started = (await fixture.events(conversationId)).filter(
      (event) => event.type === "turn_started",
    );
    expect(started).toHaveLength(1);
  });
});
