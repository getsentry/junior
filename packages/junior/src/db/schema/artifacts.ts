import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ArtifactManifest } from "@/artifacts/types";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

/**
 * One artifact, served at `<slug>.<artifact domain>`. Its source lives in git.
 * `owner_user_id` is the person who can unpublish it. It is null only for
 * artifacts imported without a verified owner.
 */
export const juniorArtifacts = pgTable(
  "junior_artifacts",
  {
    slug: text("slug").primaryKey(),
    ownerUserId: text("owner_user_id"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    // A DNS label that still fits after the `dev--` prefix of its dev host.
    check(
      "junior_artifacts_slug_check",
      sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${table.slug}) <= 58`,
    ),
    foreignKey({
      name: "junior_artifacts_owner_user_fk",
      columns: [table.ownerUserId],
      foreignColumns: [juniorUsers.id],
    }),
  ],
);

/**
 * One built commit of an artifact. The manifest never changes, so assets cache
 * forever. At most one version of an artifact is published; an artifact with
 * none serves nothing.
 */
export const juniorArtifactVersions = pgTable(
  "junior_artifact_versions",
  {
    slug: text("slug").notNull(),
    commitSha: text("commit_sha").notNull(),
    manifest: jsonb("manifest").$type<ArtifactManifest>().notNull(),
    published: boolean("published").notNull().default(false),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_artifact_versions_pk",
      columns: [table.slug, table.commitSha],
    }),
    foreignKey({
      name: "junior_artifact_versions_slug_fk",
      columns: [table.slug],
      foreignColumns: [juniorArtifacts.slug],
    }).onDelete("cascade"),
    check(
      "junior_artifact_versions_commit_sha_check",
      sql`${table.commitSha} ~ '^[0-9a-f]{40}$'`,
    ),
    uniqueIndex("junior_artifact_versions_published_uidx")
      .on(table.slug)
      .where(sql`${table.published}`),
  ],
);
