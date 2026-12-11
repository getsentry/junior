import { randomInt } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifacts, juniorArtifactVersions } from "@/db/schema/artifacts";
import type { ArtifactManifest } from "./types";

// junior-artifacts limits slugs to 48 characters. A slug is a stem plus a
// `-xxxx` suffix, so names cannot collide.
const MAX_STEM_LENGTH = 43;
const SUFFIX_LENGTH = 4;
const SUFFIX_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const RESERVE_ATTEMPTS = 5;

/** The stem of a slug for `name`: lowercase words joined by `-`. */
export function artifactSlugStem(name: string): string {
  const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  let stem = "";
  for (const word of words) {
    const next = stem ? `${stem}-${word}` : word;
    if (next.length > MAX_STEM_LENGTH) break;
    stem = next;
  }
  return stem;
}

function randomSuffix(): string {
  let suffix = "";
  for (let index = 0; index < SUFFIX_LENGTH; index += 1) {
    suffix += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)];
  }
  return suffix;
}

/**
 * Reserve a new artifact slug for `stem` and record its owner. Returns
 * undefined when every attempt hit a taken slug.
 */
export async function reserveArtifact(
  db: JuniorSqlDatabase,
  args: { ownerUserId: string; stem: string },
): Promise<string | undefined> {
  for (let attempt = 0; attempt < RESERVE_ATTEMPTS; attempt += 1) {
    const slug = `${args.stem}-${randomSuffix()}`;
    // Each attempt depends on the last one missing.
    // oxlint-disable-next-line no-await-in-loop
    const [row] = await db
      .db()
      .insert(juniorArtifacts)
      .values({ createdAt: new Date(), ownerUserId: args.ownerUserId, slug })
      .onConflictDoNothing()
      .returning({ slug: juniorArtifacts.slug });
    if (row) return row.slug;
  }
  return undefined;
}

/** Read one artifact, or undefined when no artifact has the slug. */
export async function readArtifact(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<{ ownerUserId: string | null; slug: string } | undefined> {
  const [row] = await db
    .db()
    .select({
      ownerUserId: juniorArtifacts.ownerUserId,
      slug: juniorArtifacts.slug,
    })
    .from(juniorArtifacts)
    .where(eq(juniorArtifacts.slug, slug));
  return row;
}

/** The commit of an artifact's published version, or null when none is. */
export async function readPublishedCommit(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<string | null> {
  const [row] = await db
    .db()
    .select({ commitSha: juniorArtifactVersions.commitSha })
    .from(juniorArtifactVersions)
    .where(
      and(
        eq(juniorArtifactVersions.slug, slug),
        eq(juniorArtifactVersions.published, true),
      ),
    );
  return row?.commitSha ?? null;
}

/**
 * Record a built commit of an artifact and make it the published version,
 * when the published commit is still `expectedCommitSha`. Returns false,
 * and changes nothing, when another publish got there first. Publishing a
 * commit again keeps its first manifest: a commit always builds the same
 * files.
 */
export async function publishArtifactVersion(
  db: JuniorSqlDatabase,
  args: {
    commitSha: string;
    expectedCommitSha: string | null;
    manifest: ArtifactManifest;
    slug: string;
  },
): Promise<boolean> {
  const { commitSha, manifest, slug } = args;
  // One transaction, locked per artifact: two publishes at once would both
  // try to be the published version.
  return await db.withLock(`junior:artifacts:publish:${slug}`, async () => {
    if ((await readPublishedCommit(db, slug)) !== args.expectedCommitSha) {
      return false;
    }
    const tx = db.db();
    // At most one version is published, so the old one goes first.
    await tx
      .update(juniorArtifactVersions)
      .set({ published: false })
      .where(
        and(
          eq(juniorArtifactVersions.slug, slug),
          ne(juniorArtifactVersions.commitSha, commitSha),
        ),
      );
    await tx
      .insert(juniorArtifactVersions)
      .values({
        commitSha,
        createdAt: new Date(),
        manifest,
        published: true,
        slug,
      })
      .onConflictDoUpdate({
        target: [juniorArtifactVersions.slug, juniorArtifactVersions.commitSha],
        set: { published: true },
      });
    return true;
  });
}

/** Stop serving an artifact. Its versions stay, so it can publish again. */
export async function unpublishArtifact(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<void> {
  await db
    .db()
    .update(juniorArtifactVersions)
    .set({ published: false })
    .where(eq(juniorArtifactVersions.slug, slug));
}
