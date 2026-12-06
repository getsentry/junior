import { TURN_WAKE_TOPIC } from "@/core/turn/topic";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineQueue, type EngineContext } from "@/core/engine-context";
import {
  markInputsAttempted,
  mergeUnclaimedInputPayload,
} from "@/core/turn/inbox";
import {
  appendInput,
  dropUnclaimedInputsWhere,
  dropWaitingInputsWhere,
} from "@/core/turn/schedule";
import {
  juniorConversations,
  juniorIdentities,
  juniorTurnInbox,
} from "@/db/schema";
import { turnGroupKey } from "@/turn-steps/group-key";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";
import {
  buildJuniorSqlConversation,
  createJuniorSqlFixture,
  hasJuniorPostgresTestDatabase,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

const CONVERSATION_ID = "local:conversation-1";
const LOCAL_SOURCE = {
  kind: "local",
  visibility: "private",
  conversationId: CONVERSATION_ID,
} as const;

// The fields of a stored input that its Turn's work changes in place.
describe.skipIf(!hasJuniorPostgresTestDatabase())("core input fields", () => {
  let fixture: LocalJuniorSqlFixture;
  let engineCtx: EngineContext;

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
    // The queue is the external edge; these cases read only the rows.
    vi.spyOn(testApp().queue, "send").mockResolvedValue({});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fixture.close();
  });

  function append(payload: Record<string, unknown>) {
    return appendInput(engineCtx, {
      conversationId: CONVERSATION_ID,
      actorIdentityId: "identity:actor",
      payload,
      idempotencyKey: "event-1",
      sentAt: new Date("2026-11-21T08:00:00.000Z"),
      source: LOCAL_SOURCE,
      destination: null,
      destinationKey: null,
      delivery: "interrupt",
      groupKey: turnGroupKey("identity:actor", LOCAL_SOURCE),
    });
  }

  // A Slack message's copy that has its files adds them
  // (`turn-steps/input-redelivery.ts`).
  it("merges fields into an unclaimed input's payload and keeps its others", async () => {
    await append({ text: "Message event-1", receivedAtMs: 1 });
    const readPayload = async () =>
      (
        await fixture.sql
          .db()
          .select({ payload: juniorTurnInbox.payload })
          .from(juniorTurnInbox)
      )[0]!.payload;
    const merge = (fields: Record<string, unknown>) =>
      mergeUnclaimedInputPayload(
        engineCtx,
        { conversationId: CONVERSATION_ID, idempotencyKey: "event-1" },
        fields,
        sql`true`,
      );

    await merge({ files: ["a.pdf"] });
    await expect(readPayload()).resolves.toEqual({
      text: "Message event-1",
      receivedAtMs: 1,
      files: ["a.pdf"],
    });

    // An attempt builds its prompt before the event that reads the input.
    const [input] = await fixture.sql
      .db()
      .select({ id: juniorTurnInbox.id })
      .from(juniorTurnInbox);
    await markInputsAttempted(engineCtx, [input!.id]);
    await merge({ files: ["b.pdf"] });
    await expect(readPayload()).resolves.toMatchObject({ files: ["a.pdf"] });
  });

  it("keeps the first attempt time of an input", async () => {
    await append({ text: "Message event-1" });
    const [input] = await fixture.sql
      .db()
      .select({ id: juniorTurnInbox.id })
      .from(juniorTurnInbox);
    const readAttemptedAt = async () =>
      (
        await fixture.sql
          .db()
          .select({ attemptedAt: juniorTurnInbox.attemptedAt })
          .from(juniorTurnInbox)
      )[0]!.attemptedAt;

    await markInputsAttempted(engineCtx, [input!.id]);
    const first = await readAttemptedAt();
    // A later attempt has a later now().
    await new Promise((resolve) => setTimeout(resolve, 10));
    await markInputsAttempted(engineCtx, [input!.id]);

    expect(first).toBeInstanceOf(Date);
    await expect(readAttemptedAt()).resolves.toEqual(first);
  });

  // A child-agent stop drops a stopped child's updates with a where
  // (`turn-steps/child-stops.ts`). A cancel drops a person's unclaimed
  // inputs (`api/conversations/compat__cancel-pending.ts`).
  it.each([
    ["a where", dropWaitingInputsWhere],
    ["a cancel", dropUnclaimedInputsWhere],
  ])(
    "removes the Turn-scoped payload of an input that %s drops",
    async (_name, drop) => {
      await append({
        text: "Message event-1",
        turnScoped: { secret: "sealed" },
      });

      await drop(
        engineCtx,
        CONVERSATION_ID,
        eq(juniorTurnInbox.idempotencyKey, "event-1"),
      );

      const [row] = await fixture.sql
        .db()
        .select({
          droppedAt: juniorTurnInbox.droppedAt,
          payload: juniorTurnInbox.payload,
        })
        .from(juniorTurnInbox);
      expect(row?.droppedAt).toBeInstanceOf(Date);
      expect(row?.payload).toEqual({ text: "Message event-1" });
    },
  );
});
