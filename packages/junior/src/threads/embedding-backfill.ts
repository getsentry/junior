import type { AppContext } from "@/app/context-types";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { withSpan } from "@/chat/logging";
import { backfillThreadEmbeddings } from "./embedding";

const BACKFILL_BUDGET_MS = 10_000;
const BACKFILL_CLAIM_TTL_MS = 60_000;
const BACKFILL_DONE_TTL_MS = 60 * 60 * 1_000;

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
