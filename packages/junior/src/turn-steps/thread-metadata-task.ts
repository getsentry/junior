import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import type { BotConfig } from "@/chat/config";
import {
  createThreadEmbedder,
  storeThreadEmbedding,
} from "@/threads/embedding";
import type { CompletedTurn } from "@/turn-steps/completed-turn";
import { readCompletedTurn } from "@/turn-steps/completed-turn";
import { hasThreadMetadata } from "@/threads/kind-behavior";
import { resolveRootVisibility } from "@/threads/sql/privacy";
import { createSqlStore } from "@/threads/sql/store";
import { completeObject } from "@/chat/core-model";
import { logInfo } from "@/chat/logging";
import {
  getUserMessageInstructionText,
  stripRuntimeTurnContext,
} from "@/chat/pi/transcript";
import { resolveThreadRouting } from "@/turn-steps/turn-routing";
import { withLock } from "@/chat/state/locks";
import { generateThreadMetadata } from "@/threads/metadata/generate";
import { threadMetadataInputFromSql } from "@/threads/metadata/input";
import {
  readThreadMetadata,
  writeThreadMetadata,
} from "@/threads/metadata/store";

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
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  record: CompletedTurn,
): Promise<string | undefined> {
  /*
   * TODO(dcramer): Remove the routing Source fallback after every deployed Turn
   * cursor stores Source.
   */
  const source =
    record.source ?? (await resolveThreadRouting(app, { threadId }))?.source;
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
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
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
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "turn_completed"),
        gt(juniorThreadEvents.seq, afterSeq),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(CATCH_UP_TURN_LIMIT);
  /* oxlint-disable no-await-in-loop -- Newest first: stop at the first Turn that needs metadata. CATCH_UP_TURN_LIMIT caps the loop. */
  for (const row of rows) {
    const record = await readCompletedTurn(app, row.turnId);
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
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "turn_completed"),
        sql`${juniorThreadEvents.payload}->>'turnId' = ${turnId}`,
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  const seq = rows[0]?.seq;
  if (seq === undefined) {
    throw new Error(
      `Completed Turn ${turnId} has no terminal event in Thread ${threadId}`,
    );
  }
  return seq;
}

type MetadataModels = Pick<BotConfig, "embeddingModelId" | "fastModelId">;

async function storeMetadataThroughTurn(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  args: {
    threadId: string;
    models: MetadataModels;
    terminalSeq: number;
    turnId: string;
  },
): Promise<number> {
  const { threadId, terminalSeq, turnId } = args;
  const db = app.sql.db();
  const embed = createThreadEmbedder(app, {
    cost: { threadId, turnId },
    modelId: args.models.embeddingModelId,
    operation: "conversation_embedding",
  });
  const previous = await readThreadMetadata(db, threadId);
  if (
    previous?.throughSeq !== undefined &&
    previous.throughSeq >= terminalSeq
  ) {
    await storeThreadEmbedding(db, embed, {
      threadId,
      metadata: previous,
    });
    logSkip(threadId, "turn_already_covered");
    return previous.throughSeq;
  }
  const input = await threadMetadataInputFromSql(app, threadId, terminalSeq);
  const modelId = args.models.fastModelId;
  const generated = await generateThreadMetadata({
    completeObject: (request) =>
      completeObject(app, {
        ...request,
        modelId,
        operation: "conversation_metadata",
        cost: { threadId, turnId },
      }),
    input,
    previous: previous?.summary ? { summary: previous.summary } : undefined,
  });
  const stored = await writeThreadMetadata(db, {
    threadId,
    throughSeq: terminalSeq,
    ...generated,
  });
  if (!stored) {
    logSkip(threadId, "turn_already_covered");
    return terminalSeq;
  }
  await storeThreadEmbedding(db, embed, {
    threadId,
    metadata: {
      ...generated,
      throughSeq: terminalSeq,
      ...(input.title ? { title: input.title } : undefined),
    },
  });
  return terminalSeq;
}

export async function updateThreadMetadata(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  args: {
    threadId: string;
    models: MetadataModels;
    turnId: string;
  },
): Promise<void> {
  const { threadId, turnId } = args;
  const record = await readCompletedTurn(app, turnId);
  if (!record) {
    throw new Error(`Turn ${turnId} is not completed for its metadata`);
  }
  const skipReason = await turnSkipReason(app, threadId, record);
  if (skipReason) {
    logSkip(threadId, skipReason);
    return;
  }
  const executor = app.sql;
  const thread = await createSqlStore(executor, app.state).get({
    threadId,
  });
  if (thread && !hasThreadMetadata(thread.kind)) {
    logSkip(threadId, "task_conversation");
    return;
  }
  if (thread?.transcriptPurgedAtMs !== undefined) {
    const root = await resolveRootVisibility(executor, threadId);
    if (root.visibility !== "public") {
      logSkip(threadId, "purged_private");
      return;
    }
  }

  const state = app.state;
  await state.connect();
  const locked = await withLock(
    state,
    `conversation_metadata:${threadId}`,
    async () => {
      const db = app.sql.db();
      let turn = {
        terminalSeq: await readTurnCompletedSeq(db, threadId, turnId),
        turnId,
      };
      /* oxlint-disable no-await-in-loop -- Each pass needs the metadata that the pass before stored. MAX_PASSES caps the loop. */
      for (let pass = 1; ; pass++) {
        const throughSeq = await storeMetadataThroughTurn(app, {
          threadId,
          models: args.models,
          ...turn,
        });
        const latest = await readNewerTurnNeedingMetadata(
          app,
          db,
          threadId,
          throughSeq,
        );
        if (!latest) return;
        if (pass >= MAX_PASSES) {
          throw new Error(
            `Thread metadata catch-up stopped after ${MAX_PASSES} passes with Turn ${latest.turnId} uncovered in Thread ${threadId}`,
          );
        }
        turn = latest;
      }
      /* oxlint-enable no-await-in-loop */
    },
    { keepAlive: true, ttlMs: LOCK_TTL_MS, waitMs: LOCK_WAIT_MS },
  );
  if (!locked.acquired) {
    logSkip(threadId, "update_in_progress");
  }
}
