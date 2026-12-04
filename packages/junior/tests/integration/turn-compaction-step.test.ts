import { and, eq, sql } from "drizzle-orm";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contextProvenance } from "@/chat/conversations/provenance";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import {
  historyItemFromPiMessage,
  type HistoryReplacement,
} from "@/core/history/items";
import type { CompactionRequest } from "@/core/turn/advance";
import { TurnFailedError } from "@/core/turn/failure";
import { createTurn, supersedeTurn, TURN_PRIORITY } from "@/core/turn/state";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorConversationEvents, juniorTurns } from "@/db/schema";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  CONVERSATION_ID,
  MAX_ATTEMPTS,
  messageTurnId,
  stepWith,
  startTurnEngine,
  storedReply,
  userText,
  type Step,
  type TurnEngine,
} from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

// A core step can replace the history instead of sending its model request:
// the host's `compactHistory` gives the replacement, and core commits it
// under the step's lease and History version. The host's choice of when and
// what to compact is not core's, so these tests give fixed replacements.

let engine: TurnEngine;

beforeEach(async () => {
  engine = await startTurnEngine(testApp());
});

afterEach(async () => {
  await engine.close();
});

const reply = createAssistantMessage({ type: "text", text: "Done." });

function summary(text: string): HistoryReplacement {
  return {
    createdAtMs: Date.now(),
    data: {
      type: "compaction",
      modelId: "test-model",
      summary: text,
      replacementHistory: [
        {
          item: historyItemFromPiMessage(
            {
              role: "user",
              content: [{ type: "text", text }],
              timestamp: 0,
            },
            contextProvenance,
          ),
        },
      ],
    },
  };
}

/** A step whose model gives `reply` once, and records each request it gets. */
function recordingStep(requests: Context[]): Step {
  const step = stepWith(testApp(), [reply]);
  return {
    ...step,
    client: {
      complete: (request, signal) => {
        requests.push(request.context);
        return step.client.complete(request, signal);
      },
    },
  };
}

async function replacementRows() {
  return await engine.fixture.sql
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, CONVERSATION_ID),
        eq(juniorConversationEvents.type, "compaction"),
      ),
    );
}

describe("a compacted core step", () => {
  it("commits the replacement instead of the request, and the next request sends it with the step's inputs once", async () => {
    // A saved system message folds into the request's system prompt, and the
    // replacement drops it.
    const skills = {
      role: "system" as const,
      content: "",
      sections: { skills: "<skills>a</skills>" },
      timestamp: 0,
    };
    await createSqlConversationEventStore(
      engine.fixture.sql,
      testApp().state,
    ).append(CONVERSATION_ID, [
      {
        data: historyItemFromPiMessage(skills, contextProvenance),
        idempotencyKey: "skills",
        createdAtMs: Date.now(),
      },
    ]);
    await engine.addTestInput("Summarize the deploy.");
    const requests: Context[] = [];
    const seen: CompactionRequest[] = [];

    await engine.wake({
      ...recordingStep(requests),
      compactHistory: (_turn, request) => {
        seen.push(request);
        return Promise.resolve(
          seen.length === 1 ? summary("Earlier work.") : undefined,
        );
      },
    });

    expect(seen[0]).toMatchObject({
      systemPrompt: "You are Junior.\n\n<skills>a</skills>",
      baseSystemPrompt: "You are Junior.",
      history: [{ message: skills }],
      newMessages: [
        expect.objectContaining({
          source: "input",
          message: userText("Summarize the deploy."),
        }),
      ],
      tools: [],
    });
    // The first step sent no request. The second sends the replacement,
    // then the input that the compacted step left unread.
    expect(requests.map((context) => context.messages)).toEqual([
      [userText("Earlier work."), userText("Summarize the deploy.")],
    ]);
    expect(await engine.loadHistory()).toEqual([
      userText("Earlier work."),
      userText("Summarize the deploy."),
      storedReply(reply),
    ]);
    expect(await replacementRows()).toEqual([
      expect.objectContaining({
        turnId: engine.turnId,
        idempotencyKey: `compaction:${engine.turnId}:0`,
      }),
    ]);
    expect(await engine.readTurn()).toMatchObject({ state: "completed" });
  });

  it("writes nothing when the lease is lost before the commit", async () => {
    await engine.addTestInput("Summarize the deploy.");

    await engine.advance({
      ...stepWith(testApp(), []),
      compactHistory: async () => {
        // Another invocation takes the Turn over while the host decides.
        await engine.fixture.sql
          .db()
          .update(juniorTurns)
          .set({ leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1` })
          .where(eq(juniorTurns.id, engine.turnId));
        return summary("Earlier work.");
      },
    });

    expect(await replacementRows()).toEqual([]);
    expect(await engine.readTurn()).toMatchObject({
      state: "running",
      stepSeq: 0,
    });
  });

  it("runs the step again on the newer history when another replacement commits first", async () => {
    await engine.addTestInput("Summarize the deploy.");
    const requests: Context[] = [];
    let calls = 0;

    await engine.advance({
      ...stepWith(testApp(), []),
      compactHistory: async () => {
        calls += 1;
        await createSqlConversationEventStore(
          engine.fixture.sql,
          testApp().state,
        ).replaceHistory(CONVERSATION_ID, summary("Other summary."));
        return summary("Earlier work.");
      },
    });

    // The conflict used the step's attempt.
    expect(await engine.readTurn()).toMatchObject({
      state: "queued",
      stepSeq: 0,
      attempts: 1,
    });
    expect(await replacementRows()).toEqual([
      expect.objectContaining({ turnId: null }),
    ]);

    // The other replacement has nothing after it, so the step sends its
    // request on that history.
    await engine.wake({
      ...recordingStep(requests),
      compactHistory: () => {
        calls += 1;
        return Promise.resolve(summary("Earlier work."));
      },
    });

    expect(calls).toBe(1);
    expect(requests.map((context) => context.messages)).toEqual([
      [userText("Other summary."), userText("Summarize the deploy.")],
    ]);
  });

  it("drops a stale reply's measure once the rerun saves its prompt", async () => {
    await engine.addTestInput("Summarize the deploy.");
    const answering = stepWith(testApp(), [reply]);
    await engine.advance({
      ...answering,
      client: {
        complete: async (request, signal) => {
          await engine.addTestInput("Also name the owner.");
          return answering.client.complete(request, signal);
        },
      },
    });
    expect((await engine.readTurn()).staleReplyInputTokens).toBeGreaterThan(0);
    // The rerun's saved inputs are History that the measure did not count,
    // and a later claim no longer gets them as new messages.
    const atRequest: Array<number | null> = [];
    const rerun = stepWith(testApp(), [reply]);

    await engine.advance({
      ...rerun,
      client: {
        complete: async (request, signal) => {
          atRequest.push((await engine.readTurn()).staleReplyInputTokens);
          return rerun.client.complete(request, signal);
        },
      },
    });

    expect(atRequest).toEqual([null]);
  });

  it("gives no stale reply's measure to the check after another replacement commits first", async () => {
    await engine.addTestInput("Summarize the deploy.");
    const seen: CompactionRequest[] = [];
    const store = createSqlConversationEventStore(
      engine.fixture.sql,
      testApp().state,
    );
    // An input arrives during the final request, so the reply is stale.
    const answering = stepWith(testApp(), [reply]);
    await engine.advance({
      ...answering,
      client: {
        complete: async (request, signal) => {
          await engine.addTestInput("Also name the owner.");
          return answering.client.complete(request, signal);
        },
      },
    });
    const { state, staleReplyInputTokens } = await engine.readTurn();
    expect(state).toBe("queued");
    expect(staleReplyInputTokens).toBeGreaterThan(0);

    // Another replacement, and an item after it, commit while the step
    // compacts.
    await engine.advance({
      ...stepWith(testApp(), []),
      compactHistory: async (_turn, request) => {
        seen.push(request);
        await store.replaceHistory(CONVERSATION_ID, summary("Other summary."));
        await store.append(CONVERSATION_ID, [
          {
            data: historyItemFromPiMessage(
              {
                role: "user",
                content: [{ type: "text", text: "A later note." }],
                timestamp: 0,
              },
              contextProvenance,
            ),
            idempotencyKey: "later-note",
            createdAtMs: Date.now(),
          },
        ]);
        return summary("Earlier work.");
      },
    });
    expect(await engine.readTurn()).toMatchObject({
      state: "queued",
      stepSeq: 0,
    });

    // The measure counted the History before the other replacement.
    await engine.wake({
      ...stepWith(testApp(), [reply]),
      compactHistory: (_turn, request) => {
        seen.push(request);
        return Promise.resolve(undefined);
      },
    });
    expect(seen.map((request) => request.staleReplyInputTokens)).toEqual([
      staleReplyInputTokens,
      null,
    ]);
  });

  it("ends the Turn as failed when every replacement of the step conflicts", async () => {
    await engine.addTestInput("Summarize the deploy.");
    const requests: Context[] = [];
    const events = createSqlConversationEventStore(
      engine.fixture.sql,
      testApp().state,
    );
    let calls = 0;

    await engine.wake({
      ...recordingStep(requests),
      compactHistory: async () => {
        calls += 1;
        // Bounded, so a broken cap ends the test instead of looping.
        if (calls > MAX_ATTEMPTS * 2) {
          return undefined;
        }
        // Another writer replaces the history and adds an item after it, so
        // each run of the step compacts again and conflicts again.
        await events.replaceHistory(
          CONVERSATION_ID,
          summary(`Other ${calls}.`),
        );
        await events.append(CONVERSATION_ID, [
          {
            data: historyItemFromPiMessage(
              {
                role: "user",
                content: [{ type: "text", text: `Note ${calls}.` }],
                timestamp: 0,
              },
              contextProvenance,
            ),
            idempotencyKey: `note:${calls}`,
            createdAtMs: Date.now(),
          },
        ]);
        return summary("Earlier work.");
      },
    });

    expect(calls).toBe(MAX_ATTEMPTS);
    expect(requests).toEqual([]);
    expect(
      (await replacementRows()).filter((row) => row.turnId !== null),
    ).toEqual([]);
    expect(await engine.readTurn()).toMatchObject({
      state: "failed",
      failureCode: "attempts_exhausted",
    });
  });

  it("ends a superseded Turn at its compacted step, and keeps the replacement", async () => {
    await engine.addTestInput("Summarize the deploy.");

    await engine.advance({
      ...stepWith(testApp(), []),
      // A Turn that supersedes this one arrives while the host compacts.
      compactHistory: async () => {
        await createTurn(engine.engineCtx, {
          conversationId: CONVERSATION_ID,
          priority: TURN_PRIORITY.supersede,
        });
        await supersedeTurn(engine.engineCtx, engine.turnId);
        return summary("Earlier work.");
      },
    });

    expect(await engine.readTurn()).toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    expect(await replacementRows()).toEqual([
      expect.objectContaining({ turnId: engine.turnId }),
    ]);
    expect(
      engine.queue
        .pending(TURN_ENDED_TOPIC)
        .map((message) => messageTurnId(message.payload)),
    ).toEqual([engine.turnId]);
  });

  it("does not compact a replacement that has nothing after it", async () => {
    await engine.addTestInput("Summarize the deploy.");
    let calls = 0;

    await engine.wake({
      ...stepWith(testApp(), [reply]),
      compactHistory: () => {
        calls += 1;
        // Bounded, so a broken guard ends the test instead of looping.
        return Promise.resolve(
          calls <= 2 ? summary(`Summary ${calls}.`) : undefined,
        );
      },
    });

    expect(calls).toBe(1);
    expect(await replacementRows()).toHaveLength(1);
    expect(await engine.readTurn()).toMatchObject({ state: "completed" });
  });

  it("ends the Turn as failed, with no request, when the host throws TurnFailedError", async () => {
    await engine.addTestInput("Summarize the deploy.");
    const requests: Context[] = [];

    await engine.wake({
      ...recordingStep(requests),
      compactHistory: () =>
        Promise.reject(
          new TurnFailedError("The context is over the input limit", {
            failureCode: "step_failed",
            failureReason: "unknown",
          }),
        ),
    });

    expect(requests).toEqual([]);
    expect(await replacementRows()).toEqual([]);
    expect(await engine.readTurn()).toMatchObject({
      state: "failed",
      failureCode: "step_failed",
      failureReason: "unknown",
    });
  });
});
