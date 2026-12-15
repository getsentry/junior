/**
 * Heartbeat backfill of Thread embeddings. A new embedding model
 * leaves every Thread without a vector that search can compare, until
 * its next summary. This run embeds the metadata of each such Thread.
 *
 * A completed run marks the model done for an hour, so later heartbeats make
 * one state request instead of a scan of every Thread. A run that hits its
 * budget leaves only its claim, which expires before a later heartbeat
 * continues. The backfill skips stored vectors, so runs can overlap safely.
 *
 * Attributes on the `conversation_embeddings.backfill` span:
 * - `app.conversation_embeddings.backfill.embedded.count`: Threads
 *   embedded.
 * - `app.conversation_embeddings.backfill.outcome`: `completed` when no
 *   Thread was left, else `budget_exceeded`.
 * Policy: policies/observability.md.
 */
import type { AppContext } from "@/app/context-types";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { withSpan } from "@/chat/logging";
import { backfillThreadEmbeddings } from "./embedding";

const BACKFILL_BUDGET_MS = 10_000;
const BACKFILL_CLAIM_TTL_MS = 60_000;
const BACKFILL_DONE_TTL_MS = 60 * 60 * 1_000;

/** Embed the Thread metadata that has no vector of the embedder's model. */
export async function runThreadEmbeddingBackfill(
  app: Pick<AppContext, "sql" | "state">,
  embedder: PluginEmbedder,
): Promise<void> {
  const key = `junior:conversation_embeddings:backfill:${embedder.provider}:${embedder.model}`;
  const state = app.state;
  if (!(await state.setIfNotExists(key, "running", BACKFILL_CLAIM_TTL_MS))) {
    return;
  }
  await withSpan(
    "conversation_embeddings.backfill",
    "conversation_embeddings.backfill",
    {},
    async (setSpanAttributes) => {
      const result = await backfillThreadEmbeddings({
        db: app.sql.db(),
        // Earlier heartbeat phases use part of the heartbeat, so the budget
        // starts now.
        deadlineMs: Date.now() + BACKFILL_BUDGET_MS,
        embedder,
      });
      if (result.done) {
        await state.set(key, "done", BACKFILL_DONE_TTL_MS);
      }
      setSpanAttributes({
        "app.conversation_embeddings.backfill.embedded.count": result.embedded,
        "app.conversation_embeddings.backfill.outcome": result.done
          ? "completed"
          : "budget_exceeded",
      });
    },
  );
}
