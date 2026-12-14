import type { AppContext } from "@/app/context-types";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import type { BotConfig } from "@/chat/config";
import {
  createThreadEmbedder,
  storeThreadEmbedding,
} from "@/threads/embedding";
import {
  readCompletedTurn,
  type CompletedTurn,
} from "@/threads/completed-turn";
import { hasThreadMetadata } from "@/threads/kind-behavior";
import { resolveRootVisibility } from "@/threads/sql/privacy";
import { createSqlStore } from "@/threads/sql/store";
import { completeObject } from "@/chat/core-model";
import { logInfo } from "@/chat/logging";
import {
  getUserMessageInstructionText,
  stripRuntimeTurnContext,
} from "@/chat/pi/transcript";
import { resolveThreadRouting } from "@/chat/services/turn-session-routing";
import { withLock } from "@/chat/state/locks";
import { generateThreadMetadata } from "./generate";
import { threadMetadataInputFromSql } from "./input";
import { readThreadMetadata, writeThreadMetadata } from "./store";

export const THREAD_METADATA_TASK = {
  plugin: "junior",
  name: "updateConversationMetadata",
} as const;

const LOCK_TTL_MS = 60 * 1_000;
const LOCK_WAIT_MS = 5_000;
const MAX_PASSES = 3;
const CATCH_UP_TURN_LIMIT = 20;

function hasUserInstruction(record: CompletedTurn): boolean {
  return record.messages.some(
    ({ message, provenance }) =>
      provenance.authority === "instruction" &&
      stripRuntimeTurnContext([message]).some(
        (stripped) => getUserMessageInstructionText(stripped) !== "",
      ),
  );
}

function logSkip(threadId: string, reason: string): void {
  logInfo("conversation_metadata.update.skipped", {
    "app.conversation_metadata.skip_reason": reason,
    "gen_ai.conversation.id": threadId,
  });
}

async function turnSkipReason(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  threadId: string,
  record: CompletedTurn,
): Promise<string | undefined> {
  /*
   * TODO(dcramer): Remove the routing Source fallback after every deployed Turn
   * cursor stores Source.
   */
  const source =
    record.source ??
    (await resolveThreadRouting(app, { conversationId: threadId }))?.source;
  if (!source) {
    throw new Error(`Completed Turn ${record.turnId} is missing Source`);
  }
  if (
    source.kind !== "slack" &&
    source.kind !== "web" &&
    source.kind !== "local" &&
    source.kind !== "parent_message"
  ) {
    return "unsupported_source";
  }
  if (!hasUserInstruction(record)) {
    return "no_user_instruction";
  }
  return undefined;
}

async function readNewerTurnNeedingMetadata(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  db: JuniorDatabase,
  threadId: string,
  afterSeq: number,
): Promise<{ terminalSeq: number; turnId: string } | undefined> {
  const rows = await db
    .select({
      seq: juniorThreadEvents.seq,
      turnId: sql<string>`${juniorThreadEvents.payload}->>'turnId'`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, threadId),
        eq(juniorThreadEvents.type, "turn_completed"),
        gt(juniorThreadEvents.seq, afterSeq),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(CATCH_UP_TURN_LIMIT);
  /* oxlint-disable no-await-in-loop -- Newest first: stop at the first Turn that needs metadata. CATCH_UP_TURN_LIMIT caps the loop. */
  for (const row of rows) {
    const record = await readCompletedTurn(app, threadId, row.turnId);
    if (!record) continue;
    if ((await turnSkipReason(app, threadId, record)) === undefined) {
      return { terminalSeq: row.seq, turnId: row.turnId };
    }
  }
  /* oxlint-enable no-await-in-loop */
  return undefined;
}

async function readTurnCompletedSeq(
  db: JuniorDatabase,
  threadId: string,
  turnId: string,
): Promise<number> {
  const rows = await db
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, threadId),
        eq(juniorThreadEvents.type, "turn_completed"),
        sql`${juniorThreadEvents.payload}->>'turnId' = ${turnId}`,
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  const seq = rows[0]?.seq;
  if (seq === undefined) {
    throw new Error(
      `Completed Turn ${turnId} has no terminal event in Conversation ${threadId}`,
    );
  }
  return seq;
}

type MetadataModels = Pick<BotConfig, "embeddingModelId" | "fastModelId">;

async function storeMetadataThroughTurn(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    models: MetadataModels;
    terminalSeq: number;
    turnId: string;
  },
): Promise<number> {
  const { conversationId, terminalSeq, turnId } = args;
  const db = app.sql.db();
  const embed = createThreadEmbedder(app, {
    cost: { conversationId, turnId },
    modelId: args.models.embeddingModelId,
    operation: "conversation_embedding",
  });
  const previous = await readThreadMetadata(db, conversationId);
  if (
    previous?.throughSeq !== undefined &&
    previous.throughSeq >= terminalSeq
  ) {
    await storeThreadEmbedding(db, embed, {
      conversationId,
      metadata: previous,
    });
    logSkip(conversationId, "turn_already_covered");
    return previous.throughSeq;
  }
  const input = await threadMetadataInputFromSql(
    app,
    conversationId,
    terminalSeq,
  );
  const modelId = args.models.fastModelId;
  const generated = await generateThreadMetadata({
    completeObject: (request) =>
      completeObject(app, {
        ...request,
        modelId,
        operation: "conversation_metadata",
        cost: { conversationId, turnId },
      }),
    input,
    previous: previous?.summary ? { summary: previous.summary } : undefined,
  });
  const stored = await writeThreadMetadata(db, {
    conversationId,
    throughSeq: terminalSeq,
    ...generated,
  });
  if (!stored) {
    logSkip(conversationId, "turn_already_covered");
    return terminalSeq;
  }
  await storeThreadEmbedding(db, embed, {
    conversationId,
    metadata: {
      ...generated,
      throughSeq: terminalSeq,
      ...(input.title ? { title: input.title } : undefined),
    },
  });
  return terminalSeq;
}

export async function updateThreadMetadata(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    models: MetadataModels;
    turnId: string;
  },
): Promise<void> {
  const { conversationId, turnId } = args;
  const record = await readCompletedTurn(app, conversationId, turnId);
  if (!record) {
    throw new Error(`Turn ${turnId} is not completed for its metadata`);
  }
  const skipReason = await turnSkipReason(app, conversationId, record);
  if (skipReason) {
    logSkip(conversationId, skipReason);
    return;
  }
  const executor = app.sql;
  const thread = await createSqlStore(executor, app.state).get({
    conversationId,
  });
  if (thread && !hasThreadMetadata(thread.kind)) {
    logSkip(conversationId, "task_conversation");
    return;
  }
  if (thread?.transcriptPurgedAtMs !== undefined) {
    const root = await resolveRootVisibility(executor, conversationId);
    if (root.visibility !== "public") {
      logSkip(conversationId, "purged_private");
      return;
    }
  }

  const state = app.state;
  await state.connect();
  const locked = await withLock(
    state,
    `conversation_metadata:${conversationId}`,
    async () => {
      const db = app.sql.db();
      let turn = {
        terminalSeq: await readTurnCompletedSeq(db, conversationId, turnId),
        turnId,
      };
      /* oxlint-disable no-await-in-loop -- Each pass needs the metadata that the pass before stored. MAX_PASSES caps the loop. */
      for (let pass = 1; ; pass++) {
        const throughSeq = await storeMetadataThroughTurn(app, {
          conversationId,
          models: args.models,
          ...turn,
        });
        const latest = await readNewerTurnNeedingMetadata(
          app,
          db,
          conversationId,
          throughSeq,
        );
        if (!latest) return;
        if (pass >= MAX_PASSES) {
          throw new Error(
            `Conversation metadata catch-up stopped after ${MAX_PASSES} passes with Turn ${latest.turnId} uncovered in Conversation ${conversationId}`,
          );
        }
        turn = latest;
      }
      /* oxlint-enable no-await-in-loop */
    },
    { keepAlive: true, ttlMs: LOCK_TTL_MS, waitMs: LOCK_WAIT_MS },
  );
  if (!locked.acquired) {
    logSkip(conversationId, "update_in_progress");
  }
}
