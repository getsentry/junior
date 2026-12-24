import { randomInt } from "node:crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorArtifacts, juniorArtifactVersions } from "@/db/schema/artifacts";
import type { ArtifactManifest } from "@/db/artifact";

const MAX_STEM_LENGTH = 43;
const SUFFIX_LENGTH = 4;
const SUFFIX_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const RESERVE_ATTEMPTS = 5;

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

export async function reserveArtifact(
  db: JuniorSqlDatabase,
  args: { ownerUserId: string; stem: string },
): Promise<string | undefined> {
  for (let attempt = 0; attempt < RESERVE_ATTEMPTS; attempt += 1) {
    const slug = `${args.stem}-${randomSuffix()}`;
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

async function publishLocked(
  db: JuniorSqlDatabase,
  args: { expectedCommitSha: string | null; slug: string },
  write: (tx: JuniorDatabase) => Promise<boolean>,
): Promise<boolean> {
  return await db.withLock(
    `junior:artifacts:publish:${args.slug}`,
    async () => {
      if (
        (await readPublishedCommit(db, args.slug)) !== args.expectedCommitSha
      ) {
        return false;
      }
      return await write(db.db());
    },
  );
}

export async function publishArtifactVersion(
  db: JuniorSqlDatabase,
  args: {
    commitSha: string;
    expectedCommitSha: string | null;
    manifest: ArtifactManifest;
    message: string | null;
    slug: string;
  },
): Promise<boolean> {
  const { commitSha, manifest, message, slug } = args;
  return await publishLocked(db, args, async (tx) => {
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
        message,
        published: true,
        slug,
      })
      .onConflictDoUpdate({
        target: [juniorArtifactVersions.slug, juniorArtifactVersions.commitSha],
        set: { message, published: true },
      });
    return true;
  });
}

export async function publishSavedArtifactVersion(
  db: JuniorSqlDatabase,
  args: { commitSha: string; expectedCommitSha: string | null; slug: string },
): Promise<boolean> {
  const { commitSha, slug } = args;
  return await publishLocked(db, args, async (tx) => {
    const [saved] = await tx
      .select({ commitSha: juniorArtifactVersions.commitSha })
      .from(juniorArtifactVersions)
      .where(
        and(
          eq(juniorArtifactVersions.slug, slug),
          eq(juniorArtifactVersions.commitSha, commitSha),
        ),
      );
    if (!saved) return false;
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
      .update(juniorArtifactVersions)
      .set({ published: true })
      .where(
        and(
          eq(juniorArtifactVersions.slug, slug),
          eq(juniorArtifactVersions.commitSha, commitSha),
        ),
      );
    return true;
  });
}

export async function listArtifactVersions(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<
  {
    commitSha: string;
    createdAt: Date;
    message: string | null;
    published: boolean;
  }[]
> {
  return await db
    .db()
    .select({
      commitSha: juniorArtifactVersions.commitSha,
      createdAt: juniorArtifactVersions.createdAt,
      message: juniorArtifactVersions.message,
      published: juniorArtifactVersions.published,
    })
    .from(juniorArtifactVersions)
    .where(eq(juniorArtifactVersions.slug, slug))
    .orderBy(desc(juniorArtifactVersions.createdAt));
}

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
