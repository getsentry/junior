/**
 * The stored state of artifact drafts and of the publishes that people ask
 * for from a dev preview, so the dashboard shows both without asking git.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorArtifactPublishes,
  juniorArtifacts,
} from "@/db/schema/artifacts";

/**
 * A running publish whose job stopped without a result after this long
 * failed. It is longer than one queue delivery may run.
 */
export const ARTIFACT_PUBLISH_STALE_MS = 10 * 60_000;

/** Why a publish failed, when its job stopped before it said. */
export const ARTIFACT_PUBLISH_STOPPED_ERROR =
  "Publishing stopped before it finished. Try again.";

type ArtifactPublishStatus =
  (typeof juniorArtifactPublishes.$inferSelect)["status"];

/** One publish of an artifact's draft, as the dashboard shows it. */
export interface ArtifactPublish {
  error: string | null;
  status: ArtifactPublishStatus;
  updatedAt: Date;
}

/** One requested publish, as its job reads it. */
export interface ArtifactPublishRequest {
  conversationId: string;
  id: string;
  requestedByUserId: string;
  slug: string;
}

function isStale(row: { status: string; updatedAt: Date }, nowMs: number) {
  return (
    (row.status === "queued" || row.status === "running") &&
    row.updatedAt.getTime() < nowMs - ARTIFACT_PUBLISH_STALE_MS
  );
}

/** Record that origin keeps `commitSha` as the artifact's newest draft. */
export async function recordArtifactDraft(
  db: JuniorSqlDatabase,
  slug: string,
  commitSha: string,
): Promise<void> {
  await db
    .db()
    .update(juniorArtifacts)
    .set({ draftCommitSha: commitSha, draftSavedAt: new Date() })
    .where(eq(juniorArtifacts.slug, slug));
}

/** Forget the artifact's draft when a publish took in `commitSha`. */
export async function clearArtifactDraft(
  db: JuniorSqlDatabase,
  slug: string,
  commitSha: string,
): Promise<void> {
  await db
    .db()
    .update(juniorArtifacts)
    .set({ draftCommitSha: null, draftSavedAt: null })
    .where(
      and(
        eq(juniorArtifacts.slug, slug),
        eq(juniorArtifacts.draftCommitSha, commitSha),
      ),
    );
}

/** When the artifact's unpublished draft was saved, or null for none. */
export async function readArtifactDraftSavedAt(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<Date | null> {
  const [row] = await db
    .db()
    .select({ savedAt: juniorArtifacts.draftSavedAt })
    .from(juniorArtifacts)
    .where(eq(juniorArtifacts.slug, slug));
  return row?.savedAt ?? null;
}

/**
 * Read the artifact's latest requested publish. A queued or running one
 * whose job stopped long ago reads as failed.
 */
export async function readArtifactPublish(
  db: JuniorSqlDatabase,
  slug: string,
  nowMs = Date.now(),
): Promise<ArtifactPublish | undefined> {
  const [row] = await db
    .db()
    .select({
      error: juniorArtifactPublishes.error,
      status: juniorArtifactPublishes.status,
      updatedAt: juniorArtifactPublishes.updatedAt,
    })
    .from(juniorArtifactPublishes)
    .where(eq(juniorArtifactPublishes.slug, slug));
  if (!row) return undefined;
  return isStale(row, nowMs)
    ? { ...row, error: ARTIFACT_PUBLISH_STOPPED_ERROR, status: "failed" }
    : row;
}

/**
 * Queue a publish of the artifact's draft, unless one is queued or running.
 * Returns the new request, or undefined when one is already in progress.
 */
export async function requestArtifactPublish(
  db: JuniorSqlDatabase,
  args: { conversationId: string; requestedByUserId: string; slug: string },
  nowMs = Date.now(),
): Promise<ArtifactPublishRequest | undefined> {
  const request = { ...args, id: randomUUID() };
  const values = { ...request, error: null, status: "queued" as const };
  const now = new Date(nowMs);
  const [row] = await db
    .db()
    .insert(juniorArtifactPublishes)
    .values({ ...values, updatedAt: now })
    .onConflictDoUpdate({
      target: juniorArtifactPublishes.slug,
      set: { ...values, updatedAt: now },
      setWhere: or(
        inArray(juniorArtifactPublishes.status, ["published", "failed"]),
        lt(
          juniorArtifactPublishes.updatedAt,
          new Date(nowMs - ARTIFACT_PUBLISH_STALE_MS),
        ),
      ),
    })
    .returning({ id: juniorArtifactPublishes.id });
  return row ? request : undefined;
}

/**
 * Start the job of a requested publish. Returns the request when this job
 * owns it now: it is queued, or its last job stopped long ago. Returns
 * undefined when a newer request replaced it or it already finished, and
 * `running` while another job of it may still run.
 */
export async function claimArtifactPublish(
  db: JuniorSqlDatabase,
  args: { id: string; slug: string },
  nowMs = Date.now(),
): Promise<ArtifactPublishRequest | "running" | undefined> {
  const [claimed] = await db
    .db()
    .update(juniorArtifactPublishes)
    .set({ status: "running", updatedAt: new Date(nowMs) })
    .where(
      and(
        eq(juniorArtifactPublishes.slug, args.slug),
        eq(juniorArtifactPublishes.id, args.id),
        or(
          eq(juniorArtifactPublishes.status, "queued"),
          and(
            eq(juniorArtifactPublishes.status, "running"),
            lt(
              juniorArtifactPublishes.updatedAt,
              new Date(nowMs - ARTIFACT_PUBLISH_STALE_MS),
            ),
          ),
        ),
      ),
    )
    .returning({
      conversationId: juniorArtifactPublishes.conversationId,
      id: juniorArtifactPublishes.id,
      requestedByUserId: juniorArtifactPublishes.requestedByUserId,
      slug: juniorArtifactPublishes.slug,
    });
  if (claimed) return claimed;
  const [current] = await db
    .db()
    .select({ status: juniorArtifactPublishes.status })
    .from(juniorArtifactPublishes)
    .where(
      and(
        eq(juniorArtifactPublishes.slug, args.slug),
        eq(juniorArtifactPublishes.id, args.id),
      ),
    );
  return current?.status === "running" ? "running" : undefined;
}

/** Record how the job of a requested publish ended. */
export async function finishArtifactPublish(
  db: JuniorSqlDatabase,
  request: Pick<ArtifactPublishRequest, "id" | "slug">,
  result: { status: "published" } | { error: string; status: "failed" },
): Promise<void> {
  await db
    .db()
    .update(juniorArtifactPublishes)
    .set({
      error: result.status === "failed" ? result.error : null,
      status: result.status,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(juniorArtifactPublishes.slug, request.slug),
        eq(juniorArtifactPublishes.id, request.id),
      ),
    );
}
