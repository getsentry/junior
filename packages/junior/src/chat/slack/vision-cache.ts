import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import type {
  ThreadVisionState,
  ThreadVisionSummary,
} from "@/chat/state/thread";

const VISION_CACHE_SCHEMA_VERSION = 1;
const VISION_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function visionCacheKey(threadId: string): string {
  return `vision-cache:v${VISION_CACHE_SCHEMA_VERSION}:${threadId}`;
}

const visionCacheSchema = z.object({
  schemaVersion: z.literal(VISION_CACHE_SCHEMA_VERSION),
  backfillCompletedAtMs: z.number().optional().catch(undefined),
  byFileId: z.record(z.string(), z.unknown()).catch(() => ({})),
});

const visionSummarySchema = z.object({
  summary: z.string().refine((summary) => summary.trim() !== ""),
  analyzedAtMs: z.number(),
});

function coerceVisionCache(value: unknown): ThreadVisionState {
  const parsed = visionCacheSchema.safeParse(value);
  if (!parsed.success) {
    return { byFileId: {} };
  }

  const byFileId: Record<string, ThreadVisionSummary> = {};
  for (const [fileId, rawSummary] of Object.entries(parsed.data.byFileId)) {
    if (!fileId.trim()) continue;
    const summary = visionSummarySchema.safeParse(rawSummary);
    if (summary.success) byFileId[fileId] = summary.data;
  }

  return {
    backfillCompletedAtMs: parsed.data.backfillCompletedAtMs,
    byFileId,
  };
}

export async function loadThreadVisionCache(
  app: Pick<AppContext, "state">,
  threadId: string,
): Promise<ThreadVisionState> {
  const state = app.state;
  await state.connect();
  return coerceVisionCache(await state.get(visionCacheKey(threadId)));
}

export async function persistThreadVisionCache(
  app: Pick<AppContext, "state">,
  threadId: string,
  vision: ThreadVisionState,
): Promise<void> {
  const state = app.state;
  await state.connect();
  await state.set(
    visionCacheKey(threadId),
    {
      schemaVersion: VISION_CACHE_SCHEMA_VERSION,
      backfillCompletedAtMs: vision.backfillCompletedAtMs,
      byFileId: vision.byFileId,
    },
    VISION_CACHE_TTL_MS,
  );
}
