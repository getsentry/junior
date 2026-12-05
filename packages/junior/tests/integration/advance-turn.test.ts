import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventSource } from "@sentry/junior-plugin-api";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { EVENT_MAX_WAIT_MS } from "@/chat/task-execution/mailbox-turn";
import {
  fragment,
  loader,
  skip,
  type FragmentMessage,
  type PromptLayout,
} from "@/core/prompt/layout";
import { findUnreadInputs } from "@/core/turn/inbox";
import { findTurnReplies } from "@/core/turn/replies";
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { stopTurns } from "@/core/turn/schedule";
import { claimTurn } from "@/core/turn/state";
import { juniorConversations, juniorTurnInbox, juniorTurns } from "@/db/schema";
import { buildTurnPromptLayouts } from "@/turn-steps/prompt";
import {
  modelCalls,
  setModelReplies,
  systemPromptOf,
} from "../fixtures/ai-emulator";
import type { LocalJuniorSqlFixture } from "../fixtures/sql";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../fixtures/model-stream";
import {
  ACTOR,
  capabilitySections,
  createTurnHarness,
  ONE_STEP_LEASE_MS,
  personText,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import {
  CONVERSATION_ID,
  MODEL,
  stepWith,
  sendCallReply,
  sendTool,
  startTurnEngine,
  storedReply,
  testInputs,
  promptForEveryTurn,
  testPrompt,
  userText,
  type Step,
  type TurnEngine,
  MOVE_EVERY_INPUT,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

/** A fragment message with context authority. Core sets its timestamp. */
function contextNote(text: string): FragmentMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

// A lease that has expired by the next statement.
const EXPIRED_LEASE_MS = 0;

let harness: TurnHarness;
let engine: TurnEngine;
let fixture: LocalJuniorSqlFixture;
let turnId: string;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A step whose model request runs `interrupt`, then waits until the step's
 * signal aborts. The request ends only through the abort.
 */
function interruptedStep(interrupt: () => Promise<unknown>): Step {
  const model = fakeModelClient([
    { type: "text", text: "Too late.", waitFor: "abort" },
  ]);
  return {
    client: {
      complete: async (request, signal) => {
        await interrupt();
        return model.complete(request, signal);
      },
    },
  };
}

/**
 * Injected fault: ends the lease of the step that runs now, as the host does
 * when it stops an invocation at its max duration. A lease short enough to
 * end during the step would also put the step past its deadline, so the
 * test ends it by hand.
 */
async function expireLease(forTurnId: string) {
  await fixture.sql
    .db()
    .update(juniorTurns)
    .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
    .where(eq(juniorTurns.id, forTurnId));
}

/** Waits until a lease check that started after `after` waits on a lock. */
async function blockedLeaseCheck(after?: string) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    // Its own session: a transaction would see one snapshot of
    // pg_stat_activity. Text keeps the microseconds that a Date would drop.
    const [check] = await fixture.sql.queryIsolated<{
      pid: number;
      queryStart: string;
    }>(
      `
        select pid, query_start::text as "queryStart"
        from pg_stat_activity
        where datname = current_database()
          and pid <> pg_backend_pid()
          and wait_event_type = 'Lock'
          and query ilike 'select%from "junior_turns"%'
          and query_start > coalesce($1::timestamptz, '-infinity')
      `,
      [after ?? null],
    );
    if (check) {
      return check;
    }
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for a lease check");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Matches a system prompt that starts with a layout's sections in order. */
function startsWith(layout: PromptLayout): RegExp {
  const text = layout.systemPrompt.map((section) => section.text).join("\n\n");
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
}

/** The wakes that wait for a delivery. */
function pendingWakes() {
  return harness.queue.pending(TURN_WAKE_TOPIC).length;
}

// The real path: an input goes through appendInput, and the host's wake
// consumer places it and runs the steps from the queue with the host's
// prompt layout of the Turn's platform.
describe("advanceTurn", () => {
  beforeEach(async () => {
    harness = await createTurnHarness(testApp());
  });

  afterEach(async () => {
    await harness.close();
  });

  it("does nothing for a second wake while another invocation runs the Turn", async () => {
    const { turnId } = await harness.send({ text: "How many Turns?" });
    // Another invocation holds the Turn's lease.
    await claimTurn({ ...harness.engineCtx, owner: "worker-b" }, turnId);
    const before = await harness.turn(turnId);

    await harness.runWake();

    await expect(modelCalls()).resolves.toEqual([]);
    await expect(harness.turn(turnId)).resolves.toEqual(before);
    await expect(harness.history()).resolves.toEqual([]);
    expect(pendingWakes()).toBe(0);
  });

  it("takes over a Turn whose invocation died mid-step, when the wake comes again", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([reply]);
    const { turnId } = await harness.send({ text: "How many Turns?" });
    // An invocation claims the step, then dies, and its lease runs out.
    await claimTurn(
      { ...harness.engineCtx, owner: "worker-dead", leaseMs: EXPIRED_LEASE_MS },
      turnId,
    );

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
      leaseEpoch: 2,
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
  });

  it("ends the Turn when the step completes it, and sends nothing", async () => {
    const reply = createAssistantMessage({ type: "text", text: "All done." });
    await setModelReplies([reply]);
    const { turnId } = await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    const turn = await harness.turn(turnId);
    expect(turn).toMatchObject({
      state: "completed",
      stepSeq: 1,
      leaseOwner: null,
    });
    expect(turn.endedAt).toBeInstanceOf(Date);
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
    expect(pendingWakes()).toBe(0);
  });

  it("runs the next Turn once the Turn before it ends and its end work is done", async () => {
    const first = createAssistantMessage({ type: "text", text: "Three." });
    const second = createAssistantMessage({ type: "text", text: "Four." });
    await setModelReplies([first, second]);
    const { turnId: firstId } = await harness.send({ text: "How many Turns?" });
    // Another Source's input waits behind the first Turn.
    const later = await harness.append({
      text: "And now?",
      source: {
        kind: "web",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });

    await harness.runWake();

    await expect(harness.turn(firstId)).resolves.toMatchObject({
      state: "completed",
    });
    const secondId = await harness.inputTurn(later);
    expect(secondId).not.toBe(firstId);
    // The second Turn waits for the first Turn's Turn-ended work.
    await expect(harness.turn(secondId!)).resolves.toMatchObject({
      state: "queued",
    });
    await harness.runUntilIdle();
    await expect(harness.turn(secondId!)).resolves.toMatchObject({
      state: "completed",
    });
    expect(pendingWakes()).toBe(0);
  });

  it("wakes again when it yields after a Turn ends, so the inputs behind it get placed", async () => {
    await harness.close();
    harness = await createTurnHarness(testApp(), {
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
      createAssistantMessage({ type: "text", text: "Four." }),
    ]);
    const { turnId: firstId, inputId } = await harness.send({
      text: "How many Turns?",
    });
    const db = harness.engineCtx.executor.db();
    const [sent] = await db
      .select()
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.id, inputId));
    // Another group's input waits with no Turn. Placement leaves it behind
    // the open Turn, and the Turn's end is the last step this wake runs.
    await db.insert(juniorTurnInbox).values({
      ...sent!,
      id: randomUUID(),
      groupKey: `${sent!.groupKey}:other`,
      payload: { ...sent!.payload, text: "And now?" },
      idempotencyKey: `slack-event:${randomUUID()}`,
      turnId: null,
      sentAt: new Date(),
      createdAt: new Date(),
    });

    await harness.runWake();
    await expect(harness.turn(firstId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(pendingWakes()).toBe(1);
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([
      { text: "Three.", destination: harness.destination },
      { text: "Four.", destination: harness.destination },
    ]);
  });

  it("waits out the Event batching window, then runs the Events sent in it in one Turn", async () => {
    const event = (eventKey: string) =>
      createEventSource({
        eventKey,
        eventType: "issue.created",
        identifier: "getsentry/junior",
        namespace: "github",
      });
    const first = await harness.append({
      text: "Event one",
      source: event("event-1"),
    });
    await harness.runUntilIdle();
    const second = await harness.append({
      text: "Event two",
      source: event("event-2"),
    });
    await harness.runUntilIdle();

    await expect(harness.inputTurn(first)).resolves.toBeUndefined();
    await expect(harness.inputTurn(second)).resolves.toBeUndefined();
    await expect(modelCalls()).resolves.toEqual([]);

    // Placement reads the window on the database clock, so the Events
    // arrive the longest window earlier, and the queue delivers the hold's
    // wake.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurnInbox)
      .set({
        createdAt: sql`${juniorTurnInbox.createdAt} - ${EVENT_MAX_WAIT_MS / 1000}::integer * interval '1 second'`,
      })
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    await harness.advanceTime(EVENT_MAX_WAIT_MS / 1000);
    await harness.runUntilIdle();

    const turnId = await harness.inputTurn(first);
    await expect(harness.inputTurn(second)).resolves.toBe(turnId);
    await expect(harness.turn(turnId!)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("gives a Turn with a Slack Location the slack layout's system prompt", async () => {
    const layouts = await buildTurnPromptLayouts(
      { executor: harness.engineCtx.executor, app: testApp() },
      testApp().config.bot.userName,
    );
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);
    await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    // The capability sections fold in after the layout's system prompt.
    const [call] = await modelCalls();
    expect(systemPromptOf(call)).toMatch(
      startsWith(layouts.slack.conversation),
    );
    expect(systemPromptOf(call)).not.toMatch(
      startsWith(layouts.local.conversation),
    );
  });

  it("gives a Turn with no Location the local layout's system prompt", async () => {
    const layouts = await buildTurnPromptLayouts(
      { executor: harness.engineCtx.executor, app: testApp() },
      testApp().config.bot.userName,
    );
    await harness.engineCtx.executor
      .db()
      .update(juniorConversations)
      .set({ location: null })
      .where(eq(juniorConversations.conversationId, harness.conversationId));
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);
    await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    const [call] = await modelCalls();
    expect(systemPromptOf(call)).toMatch(
      startsWith(layouts.local.conversation),
    );
  });

  it("gives the model only agent history, not the host's events", async () => {
    await createSqlConversationEventStore(
      harness.engineCtx.executor,
      testApp().state,
    ).append(harness.conversationId, [
      {
        data: {
          type: "authorization_completed",
          kind: "mcp",
          provider: "linear",
          actorId: "U123",
          authorizationId: "auth-1",
        },
        idempotencyKey: "authorization_completed:auth-1",
        createdAtMs: Date.now(),
      },
    ]);
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);
    await harness.send({ text: "How many Turns?" });

    await harness.runWake();

    const [call] = await modelCalls();
    const sent = JSON.stringify(call?.messages);
    expect(sent).toContain("How many Turns?");
    expect(sent).not.toContain("linear");
  });

  it.each(["completed", "cancelled"] as const)(
    "does not run a step of a %s Turn",
    async (state) => {
      const { turnId } = await harness.send({ text: "How many Turns?" });
      if (state === "cancelled") {
        await stopTurns(
          harness.engineCtx,
          harness.conversationId,
          MOVE_EVERY_INPUT,
        );
      } else {
        await harness.engineCtx.executor
          .db()
          .update(juniorTurns)
          .set({ state, endedAt: sql`now()`, endPublishedAt: sql`now()` })
          .where(eq(juniorTurns.id, turnId));
      }
      const before = await harness.turn(turnId);

      // A stop also wakes the Conversation, to place what waits.
      await harness.runUntilIdle();

      await expect(modelCalls()).resolves.toEqual([]);
      // Only the stopped Turn's Turn-ended work changes its row.
      const { endHandleAttempts, endHandledAt } = before;
      await expect(harness.turn(turnId)).resolves.toEqual({
        ...before,
        endHandleAttempts: expect.any(Number),
        endHandledAt: expect.toBeOneOf([endHandledAt, expect.any(Date)]),
      });
      expect(endHandleAttempts).toBe(0);
      await expect(harness.history()).resolves.toEqual([]);
      expect(pendingWakes()).toBe(0);
    },
  );

  it("reads an unread input into the history before the reply", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    await setModelReplies([reply]);
    const { turnId, inputId } = await harness.send({
      text: "How many Turns?",
    });

    await harness.runWake();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.history()).resolves.toEqual([
      capabilitySections(),
      turnContext(),
      personText("How many Turns?"),
      storedReply(reply),
    ]);
    const events = await harness.events();
    // Compat: main's visible message and turn_started come first. Memory
    // recall then records what the Turn context recalled.
    expect(events.map((event) => event.idempotencyKey)).toEqual([
      `message:inbox:${inputId}`,
      `turn:${turnId}:started`,
      `plugin:memory:operation:user-prompt:${turnId}:event:memories_recalled@1`,
      `prompt:${turnId}:0:0`,
      `prompt:${turnId}:0:1`,
      `inbox:${inputId}`,
      `step:${turnId}:0:0`,
    ]);
    expect(events.map((event) => event.data)).toMatchObject([
      {
        type: "message",
        messageId: `inbox:${inputId}`,
        role: "user",
        text: "How many Turns?",
      },
      {
        type: "turn_started",
        turnId,
        inputMessageIds: [`inbox:${inputId}`],
        surface: "slack",
      },
      { type: "structured_event", name: "memories_recalled" },
      { type: "system_message" },
      { type: "user_message", provenance: { authority: "context" } },
      {
        type: "user_message",
        provenance: { authority: "instruction", actor: ACTOR },
      },
      { type: "assistant_message" },
    ]);
    await expect(findUnreadInputs(harness.engineCtx, turnId)).resolves.toEqual(
      [],
    );
  });
});

// These cases need a fault, a timing or a layout that no edge can give, so
// they run one step at a time with a test step: model settings that throw,
// a layout with fragments around the inputs, an input or a change to the
// Turn while the model request runs, or a model request that ends only
// through its abort.
describe("advanceTurn with a test step", () => {
  beforeEach(async () => {
    engine = await startTurnEngine(testApp());
    ({ fixture, turnId } = engine);
  });

  afterEach(async () => {
    await engine.close();
  });

  /** A layout with a fragment message before the inputs and one after them. */
  function promptAroundInputs() {
    return promptForEveryTurn(
      testPrompt([
        fragment("before", { format: () => contextNote("Before the inputs.") }),
        testInputs(),
        fragment("after", { format: () => contextNote("After the inputs.") }),
      ]),
    );
  }

  async function eventKeys() {
    const events = await loadEvents();
    return events.map((event) => event.idempotencyKey);
  }

  function loadEvents() {
    return createSqlConversationEventStore(
      fixture.sql,
      testApp().state,
    ).loadCurrentHistory(CONVERSATION_ID);
  }

  it("places a waiting input before it claims the Turn, so the step reads it", async () => {
    await engine.addTestInput("How many Turns?");
    const waitingId = await engine.addTestInput("And how many failed?");
    // The input waits with no Turn, as it does once the worker places inputs.
    await fixture.sql
      .db()
      .update(juniorTurnInbox)
      .set({ turnId: null })
      .where(eq(juniorTurnInbox.id, waitingId));
    const reply = createAssistantMessage({ type: "text", text: "Three." });

    await engine.advance(stepWith(testApp(), [reply]));

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "completed",
    });
    const history = await engine.loadHistory();
    expect(history.map((message) => message.role)).toEqual([
      "user",
      "user",
      "assistant",
    ]);
  });

  it("writes the layout's messages around the inputs in layout order", async () => {
    const inputId = await engine.addTestInput("How many Turns?");
    const reply = createAssistantMessage({ type: "text", text: "Three." });

    const [unread] = await findUnreadInputs(engine.engineCtx, turnId);
    const stepStart = Date.now();
    await engine.advance({
      ...stepWith(testApp(), [reply]),
      prompt: promptAroundInputs(),
    });
    const stepEnd = Date.now();

    await expect(engine.loadHistory()).resolves.toEqual([
      userText("Before the inputs."),
      userText("How many Turns?"),
      userText("After the inputs."),
      storedReply(reply),
    ]);
    const events = await loadEvents();
    expect(events.map((event) => event.idempotencyKey)).toEqual([
      `prompt:${turnId}:0:0`,
      `inbox:${inputId}`,
      `prompt:${turnId}:0:2`,
      `step:${turnId}:0:0`,
    ]);
    expect(events.map((event) => event.data)).toEqual([
      expect.objectContaining({ provenance: { authority: "context" } }),
      expect.objectContaining({
        provenance: { authority: "instruction", actor: ACTOR },
      }),
      expect.objectContaining({ provenance: { authority: "context" } }),
      expect.anything(),
    ]);
    // Both fragment messages get the one time of the step, and the input
    // keeps its send time.
    const [before, input, after] = events;
    expect(before?.createdAtMs).toBeGreaterThanOrEqual(stepStart);
    expect(before?.createdAtMs).toBeLessThanOrEqual(stepEnd);
    expect(after?.createdAtMs).toBe(before?.createdAtMs);
    expect(input?.createdAtMs).toBe(unread?.sentAt.getTime());
  });

  it("builds a model request's prompt and model settings inside the host's prompt_assembly section", async () => {
    await engine.addTestInput("How many Turns?");
    const order: string[] = [];
    const layout = promptForEveryTurn(testPrompt());
    const { client } = stepWith(testApp(), [
      createAssistantMessage({ type: "text", text: "Three." }),
    ]);

    await engine.advance({
      client: {
        complete: (request, signal) => {
          order.push("model request");
          return client.complete(request, signal);
        },
      },
      prompt: () => {
        order.push("prompt");
        return layout();
      },
      modelSettings: () => {
        order.push("model settings");
        return Promise.resolve(MODEL);
      },
      traceSection: async (section, run) => {
        order.push(`${section} start`);
        try {
          return await run();
        } finally {
          order.push(`${section} end`);
        }
      },
    });

    expect(order).toEqual([
      "prompt_assembly start",
      "prompt",
      "model settings",
      "prompt_assembly end",
      "model request",
    ]);
  });

  it("writes a step's fragment messages once when its message is delivered again", async () => {
    await engine.addTestInput("How many Turns?");
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    const prompt = promptAroundInputs();
    await engine.advance({ ...stepWith(testApp(), [reply]), prompt });
    const written = await eventKeys();

    // The queue delivers the same message again after the step committed.
    await engine.advance({ ...stepWith(testApp(), [reply]), prompt });

    await expect(eventKeys()).resolves.toEqual(written);
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("Before the inputs."),
      userText("How many Turns?"),
      userText("After the inputs."),
      storedReply(reply),
    ]);
  });

  it("builds each step's tools from every input of the Turn and closes them after the step", async () => {
    const first = await engine.addTestInput("How many Turns?");
    const second = await engine.addTestInput("Also send it to Sam.");
    const executed: string[] = [];
    const built: string[][] = [];
    let closed = 0;
    const tools = (_turn: unknown, inputs: Array<{ inputId: string }>) => {
      built.push(inputs.map((input) => input.inputId));
      return Promise.resolve({
        definitions: [sendTool(executed)],
        onSilentEnd: () => Promise.resolve(undefined),
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: () => Promise.resolve([]),
        close: () => {
          closed += 1;
        },
      });
    };

    await engine.advance({
      ...stepWith(testApp(), [sendCallReply()]),
      tools,
    });
    // The tool step: the history has read both inputs by now.
    await engine.advance({ ...stepWith(testApp(), []), tools });

    expect(executed).toEqual(["call-1"]);
    expect(built).toEqual([
      [first, second],
      [first, second],
    ]);
    expect(closed).toBe(2);
  });

  it("commits the host messages after a tool batch and after a text reply, after them, and delivers neither", async () => {
    await engine.addTestInput("How many Turns?");
    const executed: string[] = [];
    const seen: Array<string | undefined> = [];
    const tools = () =>
      Promise.resolve({
        definitions: [sendTool(executed)],
        onSilentEnd: () => Promise.resolve(undefined),
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: (messages: Array<{ role: string }>) => {
          const last = messages.at(-1)?.role;
          seen.push(last);
          return Promise.resolve([
            {
              role: "user" as const,
              content: [{ type: "text" as const, text: `After the ${last}.` }],
              timestamp: Date.now(),
            },
          ]);
        },
        close: () => {},
      });
    const call = sendCallReply();
    const reply = createAssistantMessage({ type: "text", text: "Three." });

    await engine.advance({ ...stepWith(testApp(), [call]), tools });
    await engine.advance({ ...stepWith(testApp(), []), tools });
    await engine.advance({ ...stepWith(testApp(), [reply]), tools });

    // A reply with tool calls gets its host messages after its batch.
    expect(seen).toEqual(["toolResult", "assistant"]);
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      storedReply(call),
      expect.objectContaining({ role: "toolResult", isError: false }),
      userText("After the toolResult."),
      storedReply(reply),
      userText("After the assistant."),
    ]);
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "completed",
    });
    await expect(
      findTurnReplies(engine.engineCtx, CONVERSATION_ID, turnId),
    ).resolves.toHaveLength(1);
  });

  it("adds no fragment or input messages in a tool step", async () => {
    await engine.addTestInput("How many Turns?");
    const executed: string[] = [];
    const prompt = promptAroundInputs();
    const reply = sendCallReply();
    await engine.advance({
      ...stepWith(testApp(), [reply], [sendTool(executed)]),
      prompt,
    });
    const inputId = await engine.addTestInput("Also send it to Sam.");
    const load = vi.fn(() => Promise.resolve("Thomas likes short replies."));
    const memory = loader("memory", load, { timeoutMs: 1_000 });
    const modelSettings = vi.fn(() => Promise.resolve(MODEL));
    const pickPrompt = vi.fn(
      promptForEveryTurn(
        testPrompt([
          fragment("memory", { loader: memory, format: () => skip("unused") }),
          testInputs(),
        ]),
      ),
    );

    await engine.advance({
      ...stepWith(testApp(), [], [sendTool(executed)]),
      prompt: pickPrompt,
      modelSettings,
    });

    expect(executed).toEqual(["call-1"]);
    // A tool step picks no prompt layout, so the host reads no Location. It
    // builds no prompt and reads no model settings.
    expect(pickPrompt).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(modelSettings).not.toHaveBeenCalled();
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("Before the inputs."),
      userText("How many Turns?"),
      userText("After the inputs."),
      storedReply(reply),
      expect.objectContaining({ role: "toolResult", isError: false }),
    ]);
    await expect(findUnreadInputs(engine.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId }),
    ]);
  });

  it("stops the step when the Turn is cancelled during it, and writes nothing", async () => {
    await engine.advance(
      interruptedStep(() =>
        stopTurns(engine.engineCtx, CONVERSATION_ID, MOVE_EVERY_INPUT),
      ),
    );

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "cancelled",
      stepSeq: 0,
      leaseOwner: null,
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    // The stop's wake, which places any input left waiting.
    expect(engine.sentWakes()).toBe(1);
  });

  it("writes nothing when the model request throws its own error after a cancel", async () => {
    const model = fakeModelClient([
      { type: "text", text: "Too late.", waitFor: "abort" },
    ]);

    await engine.advance({
      client: {
        complete: async (request, signal) => {
          await stopTurns(engine.engineCtx, CONVERSATION_ID, MOVE_EVERY_INPUT);
          await model.complete(request, signal);
          throw new Error("The connection closed");
        },
      },
    });

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    // The stop's wake, which places any input left waiting.
    expect(engine.sentWakes()).toBe(1);
  });

  it("stops the step when another invocation takes over the Turn during it, and writes nothing", async () => {
    // The lease of this invocation expires, so a redelivery claims it.
    const step = interruptedStep(async () => {
      await expireLease(turnId);
      return claimTurn({ ...engine.engineCtx, owner: "worker-b" }, turnId);
    });

    await engine.advance(step);

    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "running",
      leaseOwner: "worker-b",
      leaseEpoch: 2,
      stepSeq: 0,
    });
    await expect(engine.loadHistory()).resolves.toEqual([]);
    expect(engine.sentWakes()).toBe(0);
  });

  it("goes on with the step when a lease check fails", async () => {
    await engine.addTestInput("How many Turns?");
    const reply = createAssistantMessage({ type: "text", text: "All done." });
    const step = stepWith(testApp(), [reply]);
    let abortedAfterFailedCheck: boolean | undefined;
    const failingCheck: Step = {
      ...step,
      client: {
        complete: async (request, signal) => {
          // Injected fault: a lease check fails. A table lock holds the
          // check, and the test cancels its query.
          await fixture.sql.transaction(async () => {
            await fixture.sql.execute(
              "LOCK TABLE junior_turns IN ACCESS EXCLUSIVE MODE",
            );
            const failed = await blockedLeaseCheck();
            await fixture.sql.query("select pg_cancel_backend($1)", [
              failed.pid,
            ]);
            // Checks do not overlap, so a later check means the failed one
            // has ended.
            await blockedLeaseCheck(failed.queryStart);
          });
          abortedAfterFailedCheck = signal.aborted;
          return step.client.complete(request, signal);
        },
      },
    };

    await engine.advance(failingCheck);

    expect(abortedAfterFailedCheck).toBe(false);
    await expect(engine.readTurn()).resolves.toMatchObject({
      state: "completed",
      stepSeq: 1,
    });
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
      storedReply(reply),
    ]);
  });

  it.each([
    [
      "cancelled",
      () => stopTurns(engine.engineCtx, CONVERSATION_ID, MOVE_EVERY_INPUT),
    ],
    [
      "taken over",
      async () => {
        // The lease of this invocation expires, so a redelivery can claim it.
        await expireLease(turnId);
        return claimTurn({ ...engine.engineCtx, owner: "worker-b" }, turnId);
      },
    ],
  ])(
    "leaves a Turn that was %s alone when the invocation throws",
    async (_change, interrupt) => {
      let changed: Awaited<ReturnType<TurnEngine["readTurn"]>> | undefined;
      const failure = new Error("The model settings could not be read");
      const modelSettings = async () => {
        await interrupt();
        changed = await engine.readTurn();
        throw failure;
      };

      await expect(engine.advance({ modelSettings })).rejects.toBe(failure);

      await expect(engine.readTurn()).resolves.toEqual(changed);
      await expect(engine.loadHistory()).resolves.toEqual([]);
    },
  );

  it("drops a final reply when an input arrives during the step, and runs the step again", async () => {
    await engine.addTestInput("How many Turns?");
    const reply = createAssistantMessage({ type: "text", text: "Three." });
    const step = stepWith(testApp(), [reply]);
    let lateInputId: string | undefined;

    await engine.advance({
      ...step,
      client: {
        complete: async (request, signal) => {
          lateInputId = await engine.addTestInput("And how many failed?");
          return step.client.complete(request, signal);
        },
      },
    });

    const turn = await engine.readTurn();
    // The redo is not a failed attempt, so it uses none.
    expect(turn).toMatchObject({ state: "queued", stepSeq: 0, attempts: 0 });
    expect(turn.endedAt).toBeNull();
    // The step saved the first input before its model call.
    await expect(engine.loadHistory()).resolves.toEqual([
      userText("How many Turns?"),
    ]);
    await expect(findUnreadInputs(engine.engineCtx, turnId)).resolves.toEqual([
      expect.objectContaining({ inputId: lateInputId }),
    ]);
    // The wake's loop runs the step again, so the step sends no wake.
    expect(engine.sentWakes()).toBe(0);
  });
});
