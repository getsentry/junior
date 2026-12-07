import { and, eq, isNull, sql } from "drizzle-orm";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withConversationEventLock } from "@/conversation-events/lock";
import { engineQueue, type EngineContext } from "@/core/engine-context";
import { publishEndedTurns } from "@/core/turn/ended";
import { findInputTurn, findUnplacedConversations } from "@/core/turn/inbox";
import type { PlacementRules } from "@/core/turn/place";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import {
  appendInput,
  dropUnclaimedInputsWhere,
  endFailedTurn,
  placeInputs,
  reconcileTurn,
  stopTurns,
} from "@/core/turn/schedule";
import {
  claimTurn,
  commitStep,
  failTurn,
  findOpenTurn,
  holdsLease,
  markEndWorkDone,
  releaseTurn,
} from "@/core/turn/state";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import { turnGroupKey } from "@/turn-steps/group-key";
import {
  buildJuniorSqlConversation,
  createJuniorSqlFixture,
  hasJuniorPostgresTestDatabase,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";
import { MOVE_EVERY_INPUT } from "../../../fixtures/turn-engine";

useDatabase();

const testApp = useAppContext();

const CONVERSATION_ID = "local:conversation-1";
const LOCAL_SOURCE = {
  kind: "local",
  visibility: "private",
  conversationId: CONVERSATION_ID,
} as const;
const WEB_SOURCE = {
  kind: "web",
  visibility: "private",
  conversationId: CONVERSATION_ID,
} as const;
const CONTINUE = { outcome: "continue" as const, messages: [] };
const PLACE_ALL: PlacementRules = {
  decide: async (_conversationId, inputs) => ({
    decisions: new Map(
      inputs.map((input) => [input.inputId, { kind: "place", rank: 0 }]),
    ),
  }),
  committed: async () => {},
  endsWait: () => false,
};
// The wake a worker gets when nothing is open or waits.
const IDLE_WAKE = { open: undefined, waiting: [] };

type AppendedInput = Parameters<typeof appendInput>[1];

// Builds the group key the way the host does, so these cases cover Junior's
// rule: one Actor and one Source kind per Turn.
function keyed(input: Omit<AppendedInput, "groupKey">): AppendedInput {
  return {
    ...input,
    groupKey: turnGroupKey(input.actorIdentityId ?? "none", input.source),
  };
}
const LEASE_MS = 60_000;

const wakeMessageSchema = z.looseObject({ conversationId: z.string() });
const endedMessageSchema = z.looseObject({ turnId: z.string() });

/**
 * A wake that the queue took: the committed open Turn and waiting inputs
 * that a worker would find then.
 */
type Publish = { open: string | undefined; waiting: string[] };

// The observer reads on its own connection, so it sees only committed rows,
// as a worker that takes the message does. Postgres fixtures share one
// database per test worker; PGlite fixtures do not.
describe.skipIf(!hasJuniorPostgresTestDatabase())("core input schedule", () => {
  let fixture: LocalJuniorSqlFixture;
  let engineCtx: EngineContext;
  let observer: LocalJuniorSqlFixture;
  let publishes: Publish[];
  // The Turns whose end message was sent, in send order.
  let ended: string[];

  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
    engineCtx = {
      executor: fixture.sql,
      queue: engineQueue(testApp().queue, TURN_WAKE_TOPIC),
      queueSecret: testApp().config.secrets.juniorSecret,
      log: engineLogger,
      tracer: engineTracer,
      owner: "worker-a",
      leaseMs: LEASE_MS,
      // Core records nothing of its own when a Turn ends.
      recordTurnEnd: async () => {},
    };
    observer = await createJuniorSqlFixture();
    await fixture.sql
      .db()
      .insert(juniorIdentities)
      .values(
        ["actor", "other"].map((name) => ({
          createdAt: new Date(),
          id: `identity:${name}`,
          kind: "user" as const,
          provider: "local",
          providerSubjectId: name,
          providerTenantId: "",
          updatedAt: new Date(),
        })),
      );
    await fixture.sql
      .db()
      .insert(juniorConversations)
      .values(buildJuniorSqlConversation({ conversationId: CONVERSATION_ID }));
    publishes = [];
    ended = [];
    // The queue is the external edge, so the test takes its sends.
    vi.spyOn(testApp().queue, "send").mockImplementation(
      async (topic, payload) => {
        if (topic === TURN_WAKE_TOPIC) {
          const { conversationId } = wakeMessageSchema.parse(payload);
          const open = await findOpenTurn(
            { executor: observer.sql },
            conversationId,
          );
          publishes.push({
            open: open?.turnId,
            waiting: await committedWaiting(),
          });
        } else if (topic === TURN_ENDED_TOPIC) {
          ended.push(endedMessageSchema.parse(payload).turnId);
        }
        return {};
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await observer.close();
    await fixture.close();
  });

  async function committedWaiting(): Promise<string[]> {
    const rows = await observer.sql
      .db()
      .select({ idempotencyKey: juniorTurnInbox.idempotencyKey })
      .from(juniorTurnInbox)
      .where(
        and(isNull(juniorTurnInbox.turnId), isNull(juniorTurnInbox.droppedAt)),
      )
      .orderBy(juniorTurnInbox.createdAt);
    return rows.map((row) => row.idempotencyKey);
  }

  function input(idempotencyKey: string): Omit<AppendedInput, "groupKey"> {
    return {
      conversationId: CONVERSATION_ID,
      actorIdentityId: "identity:actor",
      payload: { text: `Message ${idempotencyKey}` },
      idempotencyKey,
      sentAt: new Date("2026-11-21T08:00:00.000Z"),
      source: LOCAL_SOURCE,
      destination: null,
      destinationKey: null,
      delivery: "interrupt",
    };
  }

  function append(
    idempotencyKey: string,
    overrides: Partial<Omit<AppendedInput, "groupKey">> = {},
  ) {
    return appendInput(
      engineCtx,
      keyed({ ...input(idempotencyKey), ...overrides }),
    );
  }

  // Appends an input, then runs the placement that its wake's loop runs.
  // Undefined when the input still waits.
  async function schedule(
    idempotencyKey: string,
    overrides: Partial<Omit<AppendedInput, "groupKey">> = {},
  ): Promise<{ turnId: string | undefined }> {
    await append(idempotencyKey, overrides);
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);
    const turn = await findInputTurn(engineCtx, {
      conversationId: CONVERSATION_ID,
      idempotencyKey,
    });
    return { turnId: turn?.turnId };
  }

  // `schedule` for an input that the placement must place.
  async function place(
    idempotencyKey: string,
    overrides: Partial<Omit<AppendedInput, "groupKey">> = {},
  ): Promise<{ turnId: string }> {
    const { turnId } = await schedule(idempotencyKey, overrides);
    if (!turnId) {
      throw new Error(`${idempotencyKey} still waits`);
    }
    return { turnId };
  }

  async function complete(turnId: string) {
    await fixture.sql
      .db()
      .update(juniorTurns)
      .set({ state: "completed", endedAt: new Date() })
      .where(eq(juniorTurns.id, turnId));
  }

  async function claim(turnId: string) {
    return (await claimTurn(engineCtx, turnId))!;
  }

  async function readTurns() {
    return fixture.sql
      .db()
      .select({
        id: juniorTurns.id,
        state: juniorTurns.state,
        priority: juniorTurns.priority,
      })
      .from(juniorTurns);
  }

  async function readEnd(turnId: string) {
    const [turn] = await fixture.sql
      .db()
      .select({
        state: juniorTurns.state,
        endReason: juniorTurns.endReason,
        priority: juniorTurns.priority,
      })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turnId));
    return turn;
  }

  function interruptFrom(actorIdentityId: string, idempotencyKey: string) {
    return schedule(idempotencyKey, { actorIdentityId });
  }

  async function readInputs() {
    return fixture.sql
      .db()
      .select({
        turnId: juniorTurnInbox.turnId,
        idempotencyKey: juniorTurnInbox.idempotencyKey,
      })
      .from(juniorTurnInbox)
      .orderBy(juniorTurnInbox.createdAt);
  }

  it("stores an input waiting with no Turn, and wakes the Conversation after the insert commits", async () => {
    await expect(append("event-1")).resolves.toEqual({ duplicate: false });

    await expect(readTurns()).resolves.toEqual([]);
    await expect(
      fixture.sql
        .db()
        .select({
          turnId: juniorTurnInbox.turnId,
          source: juniorTurnInbox.source,
          delivery: juniorTurnInbox.delivery,
        })
        .from(juniorTurnInbox),
    ).resolves.toEqual([
      { turnId: null, source: LOCAL_SOURCE, delivery: "interrupt" },
    ]);
    expect(publishes).toEqual([{ open: undefined, waiting: ["event-1"] }]);
    expect(vi.mocked(testApp().queue.send)).toHaveBeenCalledWith(
      TURN_WAKE_TOPIC,
      expect.anything(),
      expect.objectContaining({
        idempotencyKey: `wake:${CONVERSATION_ID}:event-1`,
      }),
    );
  });

  it("writes nothing for a duplicate input, and wakes again with the same key", async () => {
    await append("event-1");

    await expect(append("event-1")).resolves.toEqual({ duplicate: true });

    await expect(readInputs()).resolves.toHaveLength(1);
    const keys = vi
      .mocked(testApp().queue.send)
      .mock.calls.map(([, , options]) => options?.idempotencyKey);
    expect(keys).toEqual([
      `wake:${CONVERSATION_ID}:event-1`,
      `wake:${CONVERSATION_ID}:event-1`,
    ]);
  });

  it("keeps the input when the wake fails, and the retry wakes", async () => {
    // Injected fault: the queue rejects the send after the insert.
    vi.mocked(testApp().queue.send).mockRejectedValueOnce(
      new Error("Queue unavailable"),
    );

    await expect(append("event-1")).rejects.toThrow("Queue unavailable");
    await expect(readInputs()).resolves.toEqual([
      { turnId: null, idempotencyKey: "event-1" },
    ]);

    // The source retries the same input.
    await expect(append("event-1")).resolves.toEqual({ duplicate: true });
    expect(publishes).toEqual([{ open: undefined, waiting: ["event-1"] }]);
  });

  it("appends while another writer holds the Conversation lock", async () => {
    await observer.sql.transaction(() =>
      withConversationEventLock(observer.sql, CONVERSATION_ID, async () => {
        await expect(append("event-1")).resolves.toEqual({ duplicate: false });
      }),
    );
  });

  it("places the first input in a new Turn, and a second one in the same Turn", async () => {
    const first = await place("event-1");
    const second = await place("event-2");

    expect(second.turnId).toBe(first.turnId);
    await expect(readTurns()).resolves.toEqual([
      { id: first.turnId, state: "queued", priority: 1 },
    ]);
    await expect(readInputs()).resolves.toEqual([
      { turnId: first.turnId, idempotencyKey: "event-1" },
      { turnId: first.turnId, idempotencyKey: "event-2" },
    ]);
  });

  it("drops the unclaimed inputs of a queued or claimed Turn and cancels it when none stays", async () => {
    const first = await place("event-1");
    await place("event-2");

    const dropped = await dropUnclaimedInputsWhere(
      engineCtx,
      CONVERSATION_ID,
      undefined,
    );

    expect(dropped.map((input) => input.idempotencyKey)).toEqual([
      "event-1",
      "event-2",
    ]);
    await expect(readTurns()).resolves.toEqual([
      { id: first.turnId, state: "cancelled", priority: 1 },
    ]);
    // A claimed Turn whose attempt has not taken its inputs yet.
    const second = await place("event-3");
    const running = await claim(second.turnId);
    await dropUnclaimedInputsWhere(engineCtx, CONVERSATION_ID, undefined);
    await expect(holdsLease(engineCtx, running)).resolves.toBe(false);
    expect(ended).toEqual([first.turnId, second.turnId]);
  });

  it("joins an interrupt from the same Actor and Source to the started Turn", async () => {
    const first = await place("event-1");
    await claim(first.turnId);

    await expect(schedule("event-2")).resolves.toEqual({
      turnId: first.turnId,
    });
  });

  it("keeps a deferred input waiting while the Turn runs, then places it with the next one in a new Turn", async () => {
    const first = await place("event-1");
    const running = await claim(first.turnId);

    await expect(schedule("event-2", { delivery: "defer" })).resolves.toEqual({
      turnId: undefined,
    });
    await expect(schedule("event-3", { delivery: "defer" })).resolves.toEqual({
      turnId: undefined,
    });
    await failTurn(
      engineCtx,
      running,
      "overloaded",
      {
        failureCode: "model_failed",
      },
      [],
    );
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);

    const [, second, third] = await readInputs();
    expect(second!.turnId).not.toBeNull();
    expect(second!.turnId).not.toBe(first.turnId);
    expect(third!.turnId).toBe(second!.turnId);
  });

  it("keeps B1 and every later input waiting while A1's Turn is open, so A2 never jumps B1", async () => {
    const a1 = await place("event-1");
    const b1 = await schedule("event-2", { actorIdentityId: "identity:other" });
    const a2 = await schedule("event-3");
    const web = await schedule("event-4", { source: WEB_SOURCE });

    expect([b1, a2, web]).toEqual([
      { turnId: undefined },
      { turnId: undefined },
      { turnId: undefined },
    ]);

    await complete(a1.turnId);
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);

    const [, b, a, w] = await readInputs();
    expect(b!.turnId).not.toBeNull();
    expect([a!.turnId, w!.turnId]).toEqual([null, null]);
  });

  it("keeps an input of another group key waiting, even from one Actor and Source", async () => {
    await place("event-1");

    await appendInput(engineCtx, {
      ...input("event-2"),
      groupKey: "host:other-group",
    });
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);

    const [, other] = await readInputs();
    expect(other!.turnId).toBeNull();
  });

  it("wakes the Conversation when a Turn ends, so the input waiting behind it gets placed", async () => {
    const first = await place("event-1");
    await schedule("event-2", { actorIdentityId: "identity:other" });
    const running = await claim(first.turnId);

    await failTurn(
      engineCtx,
      running,
      "overloaded",
      {
        failureCode: "model_failed",
      },
      [],
    );
    publishes = [];
    await reconcileTurn(engineCtx, first.turnId);

    expect(publishes).toEqual([{ open: undefined, waiting: ["event-2"] }]);
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);
    const [, second] = await readInputs();
    // The next Turn waits for the first Turn's Turn-ended work.
    await expect(
      claimTurn(engineCtx, second!.turnId!),
    ).resolves.toBeUndefined();
    await markEndWorkDone(engineCtx, first.turnId);
    await expect(claimTurn(engineCtx, second!.turnId!)).resolves.toMatchObject({
      turnId: second!.turnId,
    });
  });

  it("supersedes a running Turn for an interrupt from another Actor, and ends it when its step commits", async () => {
    const alice = await place("event-1");
    const running = await claim(alice.turnId);

    const deferred = await schedule("event-2", {
      actorIdentityId: "identity:other",
      delivery: "defer",
    });
    const bob = await interruptFrom("identity:other", "event-3");

    // Interrupts go first, so bob's Turn supersedes alice's. The deferred
    // input of bob's group waits, since a Turn is open.
    expect(deferred).toEqual({ turnId: undefined });
    await expect(readEnd(bob.turnId!)).resolves.toMatchObject({ priority: 0 });
    await expect(claimTurn(engineCtx, bob.turnId!)).resolves.toBeUndefined();
    await expect(
      commitStep(engineCtx, running, CONTINUE, [], []),
    ).resolves.toBe("superseded");
    await expect(readEnd(alice.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    await markEndWorkDone(engineCtx, alice.turnId);
    await expect(claimTurn(engineCtx, bob.turnId!)).resolves.toMatchObject({
      turnId: bob.turnId,
    });
  });

  it("ends a superseded Turn at once when it waits between steps, and says it ended", async () => {
    const alice = await place("event-1");
    await commitStep(engineCtx, await claim(alice.turnId), CONTINUE, [], []);

    const bob = await interruptFrom("identity:other", "event-2");

    await expect(readEnd(alice.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    expect(ended).toEqual([alice.turnId]);
    await markEndWorkDone(engineCtx, alice.turnId);
    await expect(claimTurn(engineCtx, bob.turnId!)).resolves.toMatchObject({
      turnId: bob.turnId,
    });
  });

  it("ends a superseded Turn whose step fails", async () => {
    const alice = await place("event-1");
    const running = await claim(alice.turnId);
    await interruptFrom("identity:other", "event-2");

    await expect(releaseTurn(engineCtx, running)).resolves.toBe("cancelled");

    await expect(readEnd(alice.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
  });

  it("joins later input of the superseding group to its Turn, and keeps another group's waiting", async () => {
    const alice = await place("event-1");
    await claim(alice.turnId);
    const bob = await interruptFrom("identity:other", "event-2");

    const bobAgain = await interruptFrom("identity:other", "event-3");
    const aliceAgain = await interruptFrom("identity:actor", "event-4");

    expect(bobAgain.turnId).toBe(bob.turnId);
    expect(aliceAgain).toEqual({ turnId: undefined });
  });

  it("lets a superseding Turn be superseded in turn", async () => {
    const alice = await place("event-1");
    const runningAlice = await claim(alice.turnId);
    const bob = await interruptFrom("identity:other", "event-2");
    await commitStep(engineCtx, runningAlice, CONTINUE, [], []);
    await markEndWorkDone(engineCtx, alice.turnId);
    const runningBob = await claim(bob.turnId!);

    const aliceAgain = await interruptFrom("identity:actor", "event-3");

    await expect(readEnd(bob.turnId!)).resolves.toMatchObject({ priority: 1 });
    await expect(
      commitStep(engineCtx, runningBob, CONTINUE, [], []),
    ).resolves.toBe("superseded");
    await markEndWorkDone(engineCtx, bob.turnId!);
    await expect(
      claimTurn(engineCtx, aliceAgain.turnId!),
    ).resolves.toMatchObject({ turnId: aliceAgain.turnId });
  });

  it("waits for the Conversation lock before it claims a Turn", async () => {
    const turn = await place("event-1");
    let claimed: Awaited<ReturnType<typeof claimTurn>> | "pending" = "pending";
    let claiming: Promise<void> | undefined;

    // The observer holds the lock the way placeInputs does while it places
    // inputs, so the claim cannot start the Turn in between.
    await observer.sql.transaction(() =>
      withConversationEventLock(observer.sql, CONVERSATION_ID, async () => {
        claiming = claimTurn(engineCtx, turn.turnId).then((result) => {
          claimed = result;
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(claimed).toBe("pending");
      }),
    );
    await claiming;

    expect(claimed).toMatchObject({ turnId: turn.turnId });
  });

  it("refuses an input row whose group key differs from its Turn's other inputs", async () => {
    const local = await place("event-1");
    await append("event-2", { source: WEB_SOURCE });

    await expect(
      fixture.sql
        .db()
        .update(juniorTurnInbox)
        .set({ turnId: local.turnId })
        .where(eq(juniorTurnInbox.idempotencyKey, "event-2")),
    ).rejects.toMatchObject({
      cause: { constraint: "junior_turn_inbox_one_group" },
    });
  });

  it("returns a failed Turn's unclaimed inputs to wait in the fail commit, and reconcileTurn wakes the Conversation to place them", async () => {
    const failed = await place("event-1");
    const claimed = await claim(failed.turnId);
    await place("event-2");
    const fail = () =>
      endFailedTurn(
        engineCtx,
        claimed,
        "overloaded",
        { failureCode: "model_failed" },
        { prompt: [], messages: [] },
      );

    await expect(fail()).resolves.toBe(true);

    const waiting = [
      { turnId: null, idempotencyKey: "event-1" },
      { turnId: null, idempotencyKey: "event-2" },
    ];
    await expect(readInputs()).resolves.toEqual(waiting);
    await expect(readTurns()).resolves.toHaveLength(1);
    publishes = [];

    await reconcileTurn(engineCtx, failed.turnId);
    expect(publishes).toEqual([
      { open: undefined, waiting: ["event-1", "event-2"] },
    ]);

    // The lease is gone, so a second fail changes nothing.
    await expect(fail()).resolves.toBe(false);
    await expect(readInputs()).resolves.toEqual(waiting);

    // The next placement puts them in a new Turn together.
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);
    const [next] = (await readInputs()).map((input) => input.turnId);
    expect(next).not.toBe(failed.turnId);
    await expect(readInputs()).resolves.toEqual([
      { turnId: next, idempotencyKey: "event-1" },
      { turnId: next, idempotencyKey: "event-2" },
    ]);
  });

  it("leaves a Turn alone when a worker whose lease was taken fails it", async () => {
    const placed = await place("event-1");
    const stale = (await claimTurn(
      { ...engineCtx, leaseMs: 0 },
      placed.turnId,
    ))!;
    const taken = (await claimTurn(
      { ...engineCtx, owner: "worker-b" },
      placed.turnId,
    ))!;
    await place("event-2");
    const readEvents = () =>
      fixture.sql
        .db()
        .select({ seq: juniorConversationEvents.seq })
        .from(juniorConversationEvents)
        .where(eq(juniorConversationEvents.conversationId, CONVERSATION_ID));
    const before = await readEvents();
    const inputs = await readInputs();

    await expect(
      endFailedTurn(
        engineCtx,
        stale,
        "overloaded",
        { failureCode: "model_failed" },
        {
          prompt: [
            {
              source: "fragment",
              fragment: "stale",
              message: { role: "user", content: "Stale.", timestamp: 0 },
              events: [],
            },
          ],
          messages: [],
        },
      ),
    ).resolves.toBe(false);

    await expect(readEvents()).resolves.toEqual(before);
    await expect(readInputs()).resolves.toEqual(inputs);
    await expect(readTurns()).resolves.toMatchObject([{ state: "running" }]);
    await expect(holdsLease(engineCtx, taken)).resolves.toBe(true);
  });

  it("returns a failed Turn's unclaimed inputs to wait beside another group's waiting input", async () => {
    const failed = await place("event-1");
    const claimed = await claim(failed.turnId);
    await place("event-2");
    await append("event-3", {
      actorIdentityId: "identity:other",
      delivery: "defer",
    });

    await endFailedTurn(
      engineCtx,
      claimed,
      "overloaded",
      { failureCode: "model_failed" },
      { prompt: [], messages: [] },
    );
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);

    const [first, second, other] = await readInputs();
    expect(first!.turnId).not.toBeNull();
    expect(first!.turnId).not.toBe(failed.turnId);
    expect(second!.turnId).toBe(first!.turnId);
    expect(other!.turnId).toBeNull();
  });

  it("keeps a failed Turn's prompt with its fragments' host events", async () => {
    const failed = await place("event-1");
    const claimed = await claim(failed.turnId);
    const event = {
      type: "host_note",
      schemaVersion: 1,
      payload: { text: "Shown." },
      idempotencyKey: "note:shown",
      createdAtMs: 1_000,
    };

    await endFailedTurn(
      engineCtx,
      claimed,
      "overloaded",
      { failureCode: "model_failed" },
      {
        prompt: [
          {
            source: "fragment",
            fragment: "note",
            message: {
              role: "user",
              content: [{ type: "text", text: "Shown." }],
              timestamp: 1_000,
            },
            events: [event],
          },
        ],
        messages: [],
      },
    );

    const rows = await fixture.sql
      .db()
      .select({ payload: juniorConversationEvents.payload })
      .from(juniorConversationEvents)
      .where(eq(juniorConversationEvents.type, "host_note"));
    expect(rows).toEqual([{ payload: event.payload }]);
  });

  it("returns nothing for a completed Turn", async () => {
    const completed = await place("event-1");
    await complete(completed.turnId);
    publishes = [];

    await reconcileTurn(engineCtx, completed.turnId);

    await expect(readInputs()).resolves.toEqual([
      { turnId: completed.turnId, idempotencyKey: "event-1" },
    ]);
    // The end wakes the Conversation, in case input waits behind the Turn.
    expect(publishes).toEqual([IDLE_WAKE]);
  });

  it("says a cancelled Turn ended once, and reconcileTurn leaves its inputs on it", async () => {
    const cancelled = await place("event-1");
    publishes = [];

    await stopTurns(engineCtx, CONVERSATION_ID, MOVE_EVERY_INPUT);
    await reconcileTurn(engineCtx, cancelled.turnId);

    expect(publishes).toEqual([IDLE_WAKE, IDLE_WAKE]);
    // The stop's send is recorded, so the later reconcile sends none.
    expect(ended).toEqual([cancelled.turnId]);
    await expect(readTurns()).resolves.toHaveLength(1);
    await expect(readInputs()).resolves.toEqual([
      { turnId: cancelled.turnId, idempotencyKey: "event-1" },
    ]);
  });

  it("stops the running Turn and the Turn that supersedes it, so no Turn starts", async () => {
    const running = await place("event-1");
    await claim(running.turnId);
    const queued = await interruptFrom("identity:other", "event-2");
    publishes = [];

    const { turnIds: stopped } = await stopTurns(
      engineCtx,
      CONVERSATION_ID,
      MOVE_EVERY_INPUT,
    );
    await reconcileTurn(engineCtx, running.turnId);

    expect([...stopped].sort()).toEqual(
      [running.turnId, queued.turnId!].sort(),
    );
    await expect(readEnd(running.turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(readEnd(queued.turnId!)).resolves.toMatchObject({
      state: "cancelled",
    });
    expect([...ended].sort()).toEqual([running.turnId, queued.turnId!].sort());
    // Each end wakes the Conversation, and the wakes find nothing to start.
    expect(publishes).toEqual([IDLE_WAKE, IDLE_WAKE, IDLE_WAKE]);
  });

  it("stops by sent time: drops the inputs sent by the cutoff and returns later ones to wait, then wakes the Conversation", async () => {
    const at = (minute: number) => new Date(`2026-11-21T08:0${minute}:00.000Z`);
    const running = await place("event-1");
    await claim(running.turnId);
    await place("event-2", { sentAt: at(2) });
    await append("event-3", {
      actorIdentityId: "identity:other",
      sentAt: at(3),
      delivery: "defer",
    });
    publishes = [];

    const stopped = await stopTurns(engineCtx, CONVERSATION_ID, {
      ...MOVE_EVERY_INPUT,
      sentAtOrBeforeMs: at(1).getTime(),
    });

    expect(stopped.turnIds).toEqual([running.turnId]);
    expect(stopped.dropped).toEqual([
      expect.objectContaining({
        idempotencyKey: "event-1",
        source: LOCAL_SOURCE,
        sentAt: at(0),
      }),
    ]);
    expect(stopped.returned.map((input) => input.idempotencyKey)).toEqual([
      "event-2",
      "event-3",
    ]);
    await expect(readInputs()).resolves.toEqual([
      { turnId: running.turnId, idempotencyKey: "event-1" },
      { turnId: null, idempotencyKey: "event-2" },
      { turnId: null, idempotencyKey: "event-3" },
    ]);
    await expect(readTurns()).resolves.toHaveLength(1);
    expect(ended).toEqual([running.turnId]);
    // The stopped Turn's reconcile wakes the Conversation after the commit.
    expect(publishes).toEqual([
      { open: undefined, waiting: ["event-2", "event-3"] },
    ]);

    // Inputs of two group keys cannot share a Turn, so the placement that
    // the wake runs gives the first a Turn, and the second waits behind it.
    await placeInputs(engineCtx, CONVERSATION_ID, PLACE_ALL);
    const [, next, after] = await readInputs();
    expect(next!.turnId).not.toBeNull();
    expect(next!.turnId).not.toBe(running.turnId);
    expect(after!.turnId).toBeNull();
  });

  it("returns what a stop dropped and returned when its sends fail, and the sweep finds the waiting input", async () => {
    const at = (minute: number) => new Date(`2026-11-21T08:0${minute}:00.000Z`);
    const running = await place("event-1");
    await claim(running.turnId);
    await place("event-2", { sentAt: at(2) });
    vi.mocked(testApp().queue.send).mockRejectedValue(
      new Error("queue unavailable"),
    );

    const stopped = await stopTurns(engineCtx, CONVERSATION_ID, {
      ...MOVE_EVERY_INPUT,
      sentAtOrBeforeMs: at(1).getTime(),
    });

    expect(stopped.dropped.map((input) => input.idempotencyKey)).toEqual([
      "event-1",
    ]);
    expect(stopped.returned.map((input) => input.idempotencyKey)).toEqual([
      "event-2",
    ]);
    await expect(
      findUnplacedConversations(engineCtx, { staleMs: 0, limit: 10_000 }),
    ).resolves.toContainEqual(
      expect.objectContaining({ conversationId: CONVERSATION_ID }),
    );
  });

  it("still wakes the Conversation when a stop's Turn-ended send fails, and the wake's start sends it", async () => {
    const at = (minute: number) => new Date(`2026-11-21T08:0${minute}:00.000Z`);
    const running = await place("event-1");
    await claim(running.turnId);
    await place("event-2", { sentAt: at(2) });
    const send = vi.mocked(testApp().queue.send);
    const deliver = send.getMockImplementation()!;
    send.mockImplementation(async (topic, payload, options) => {
      if (topic === TURN_ENDED_TOPIC) {
        throw new Error("queue unavailable");
      }
      return deliver(topic, payload, options);
    });
    publishes = [];

    await stopTurns(engineCtx, CONVERSATION_ID, {
      ...MOVE_EVERY_INPUT,
      sentAtOrBeforeMs: at(1).getTime(),
    });

    expect(publishes).toEqual([{ open: undefined, waiting: ["event-2"] }]);
    expect(ended).toEqual([]);
    send.mockImplementation(deliver);
    // What each wake runs first.
    await publishEndedTurns(engineCtx, CONVERSATION_ID);
    expect(ended).toEqual([running.turnId]);
  });

  it("drops waiting inputs sent by the cutoff, and keeps later ones waiting", async () => {
    const at = (minute: number) => new Date(`2026-11-21T08:0${minute}:00.000Z`);
    for (const [key, minute] of [
      ["event-1", 0],
      ["event-2", 2],
    ] as const) {
      await append(key, { sentAt: at(minute) });
    }

    const stopped = await stopTurns(engineCtx, CONVERSATION_ID, {
      ...MOVE_EVERY_INPUT,
      sentAtOrBeforeMs: at(1).getTime(),
    });

    expect(stopped.dropped.map((input) => input.idempotencyKey)).toEqual([
      "event-1",
    ]);
    expect(stopped.returned.map((input) => input.idempotencyKey)).toEqual([
      "event-2",
    ]);
    const rows = await fixture.sql
      .db()
      .select({
        idempotencyKey: juniorTurnInbox.idempotencyKey,
        turnId: juniorTurnInbox.turnId,
        dropped: sql<boolean>`${juniorTurnInbox.droppedAt} is not null`,
      })
      .from(juniorTurnInbox)
      .orderBy(juniorTurnInbox.idempotencyKey);
    expect(rows).toEqual([
      { idempotencyKey: "event-1", turnId: null, dropped: true },
      { idempotencyKey: "event-2", turnId: null, dropped: false },
    ]);
  });

  it("wakes the Conversation when a stop keeps a waiting input and stops no Turn", async () => {
    const at = (minute: number) => new Date(`2026-11-21T08:0${minute}:00.000Z`);
    await append("later", { sentAt: at(2) });
    publishes = [];

    const stopped = await stopTurns(engineCtx, CONVERSATION_ID, {
      ...MOVE_EVERY_INPUT,
      sentAtOrBeforeMs: at(1).getTime(),
    });

    expect(stopped).toMatchObject({ turnIds: [], dropped: [] });
    expect(stopped.returned.map((input) => input.idempotencyKey)).toEqual([
      "later",
    ]);
    expect(publishes).toEqual([{ open: undefined, waiting: ["later"] }]);
  });

  it("drops every unread input of a stop with no cutoff", async () => {
    const running = await place("event-1");
    await claim(running.turnId);
    await place("event-2");

    const stopped = await stopTurns(
      engineCtx,
      CONVERSATION_ID,
      MOVE_EVERY_INPUT,
    );

    expect(stopped.dropped.map((input) => input.idempotencyKey)).toEqual([
      "event-1",
      "event-2",
    ]);
    expect(stopped.returned).toEqual([]);
    await expect(readTurns()).resolves.toHaveLength(1);
  });
});
