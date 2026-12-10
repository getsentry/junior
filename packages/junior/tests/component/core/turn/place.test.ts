import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineQueue, type EngineContext } from "@/core/engine-context";
import type { PlacementDecision, PlacementRules } from "@/core/turn/place";
import { placeInputs } from "@/core/turn/schedule";
import { claimTurn, createTurn, releaseTurn } from "@/core/turn/state";
import { TURN_ENDED_TOPIC, TURN_WAKE_TOPIC } from "@/core/turn/topic";
import {
  juniorConversations,
  juniorIdentities,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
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

useDatabase();

const CONVERSATION_ID = "local:conversation-1";
const SOURCE = {
  kind: "local",
  visibility: "private",
  conversationId: CONVERSATION_ID,
} as const;
const endedMessageSchema = z.looseObject({ turnId: z.string() });

// Rules that give each input the decision a test names.
function rules(
  decisions:
    | Record<string, PlacementDecision>
    | ((nowMs: number) => Record<string, PlacementDecision>),
): PlacementRules {
  return {
    decide: async (_conversationId, inputs, { nowMs }) => {
      const decided =
        typeof decisions === "function" ? decisions(nowMs) : decisions;
      return {
        decisions: new Map(
          inputs.map((input) => [
            input.inputId,
            decided[input.inputId] ?? { kind: "place", rank: 0 },
          ]),
        ),
      };
    },
    committed: async () => {},
    endsWait: () => false,
  };
}

const testApp = useAppContext();

describe.skipIf(!hasJuniorPostgresTestDatabase())("placeInputs", () => {
  let fixture: LocalJuniorSqlFixture;
  let engineCtx: EngineContext;
  let sent: Array<{ topic: string; payload: unknown; delaySeconds?: number }>;

  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
    engineCtx = {
      executor: fixture.sql,
      queue: engineQueue(testApp().queue, TURN_WAKE_TOPIC),
      queueSecret: testApp().config.secrets.juniorSecret,
      log: engineLogger,
      tracer: engineTracer,
      owner: "worker-a",
      leaseMs: 60_000,
      // Core records nothing of its own when a Turn ends.
      recordTurnEnd: async () => {},
    };
    await fixture.sql.db().insert(juniorIdentities).values({
      createdAt: new Date(),
      id: "identity:actor",
      kind: "user",
      provider: "local",
      providerSubjectId: "actor",
      providerTenantId: "",
      updatedAt: new Date(),
    });
    await fixture.sql
      .db()
      .insert(juniorConversations)
      .values(buildJuniorSqlConversation({ conversationId: CONVERSATION_ID }));
    sent = [];
    // The queue is the external edge, so the test takes its sends.
    vi.spyOn(testApp().queue, "send").mockImplementation(
      async (topic, payload, options) => {
        sent.push({ topic, payload, delaySeconds: options?.delaySeconds });
        return {};
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fixture.close();
  });

  // Adds a waiting input, sent `second` seconds into the test's minute, and
  // returns its id.
  async function wait(
    groupKey: string,
    second: number,
    turnId: string | null = null,
  ): Promise<string> {
    const id = randomUUID();
    await fixture.sql
      .db()
      .insert(juniorTurnInbox)
      .values({
        id,
        conversationId: CONVERSATION_ID,
        turnId,
        delivery: "defer",
        actorIdentityId: "identity:actor",
        groupKey,
        source: SOURCE,
        payload: { text: groupKey },
        idempotencyKey: `key:${randomUUID()}`,
        sentAt: new Date(Date.UTC(2026, 10, 28, 8, 0, second)),
      });
    return id;
  }

  async function readInputs() {
    return fixture.sql
      .db()
      .select({
        id: juniorTurnInbox.id,
        turnId: juniorTurnInbox.turnId,
        groupKey: juniorTurnInbox.groupKey,
        droppedAt: juniorTurnInbox.droppedAt,
      })
      .from(juniorTurnInbox)
      .orderBy(asc(juniorTurnInbox.sentAt));
  }

  async function readTurn(turnId: string) {
    const [turn] = await fixture.sql
      .db()
      .select()
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turnId));
    return turn!;
  }

  it("drops, holds and places in one commit, and wakes when the hold ends", async () => {
    const goneId = await wait("person", 0);
    await wait("person", 1);
    const laterId = await wait("other", 2);

    await placeInputs(
      engineCtx,
      CONVERSATION_ID,
      rules((nowMs) => ({
        [goneId]: { kind: "drop" },
        [laterId]: { kind: "hold", until: nowMs + 30_000 },
      })),
    );

    const [gone, person, later] = await readInputs();
    expect(gone).toMatchObject({ turnId: null, droppedAt: expect.any(Date) });
    expect(person).toMatchObject({ turnId: expect.any(String) });
    expect(later).toMatchObject({ turnId: null, droppedAt: null });
    expect(sent).toEqual([
      expect.objectContaining({
        topic: TURN_WAKE_TOPIC,
        delaySeconds: 30,
      }),
    ]);
  });

  it("supersedes a started queued Turn for another group's interrupt and says the Turn ended", async () => {
    const { turnId: runningId } = await createTurn(engineCtx, {
      conversationId: CONVERSATION_ID,
      priority: 1,
    });
    await wait("person", 0, runningId);
    // An attempt of the Turn started, and it waits queued for the next one.
    await releaseTurn(engineCtx, (await claimTurn(engineCtx, runningId))!);
    const interruptId = await wait("other", 1);
    await fixture.sql
      .db()
      .update(juniorTurnInbox)
      .set({ delivery: "interrupt" })
      .where(eq(juniorTurnInbox.id, interruptId));

    await placeInputs(engineCtx, CONVERSATION_ID, rules({}));

    await expect(readTurn(runningId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    const [, interrupt] = await readInputs();
    await expect(readTurn(interrupt!.turnId!)).resolves.toMatchObject({
      state: "queued",
      priority: 0,
    });
    expect(
      sent
        .filter((message) => message.topic === TURN_ENDED_TOPIC)
        .map((message) => endedMessageSchema.parse(message.payload).turnId),
    ).toEqual([runningId]);
  });

  it("asks the rules nothing when no input waits", async () => {
    const decide = vi.fn<PlacementRules["decide"]>();

    await placeInputs(engineCtx, CONVERSATION_ID, {
      decide,
      committed: async () => {},
      endsWait: () => false,
    });

    expect(decide).not.toHaveBeenCalled();
  });
});
