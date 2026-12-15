import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorArtifactPublishes,
  juniorArtifacts,
} from "@/db/schema/artifacts";

export const ARTIFACT_PUBLISH_STALE_MS = 10 * 60_000;

export const ARTIFACT_PUBLISH_STOPPED_ERROR =
  "Publishing stopped before it finished. Try again.";

type ArtifactPublishStatus =
  (typeof juniorArtifactPublishes.$inferSelect)["status"];

export interface ArtifactPublish {
  error: string | null;
  status: ArtifactPublishStatus;
  updatedAt: Date;
}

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
