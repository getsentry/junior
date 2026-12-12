import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ArtifactManifest } from "@/artifacts/types";
import { juniorThreads } from "./threads";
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
 * One built commit of an artifact, saved when it is published. The manifest
 * never changes, so assets cache forever. At most one version of an artifact
 * is published; an artifact with none serves nothing.
 */
export const juniorArtifactVersions = pgTable(
  "junior_artifact_versions",
  {
    slug: text("slug").notNull(),
    commitSha: text("commit_sha").notNull(),
    manifest: jsonb("manifest").$type<ArtifactManifest>().notNull(),
    /** The subject line of the commit. Null on versions saved before it was. */
    message: text("message"),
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

/**
 * The dev preview of an artifact: its dev server in the sandbox of one
 * Conversation, served at `dev--<slug>.<artifact domain>` to the people who
 * can read that Conversation. A new preview of the artifact replaces it.
 */
export const juniorArtifactPreviews = pgTable(
  "junior_artifact_previews",
  {
    slug: text("slug").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    sandboxId: text("sandbox_id").notNull(),
    /** The sandbox's public URL of the dev server port. */
    upstreamUrl: text("upstream_url").notNull(),
    /** The checkout of the dev server, so a viewer can start it again. */
    checkoutPath: text("checkout_path"),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "junior_artifact_previews_slug_fk",
      columns: [table.slug],
      foreignColumns: [juniorArtifacts.slug],
    }).onDelete("cascade"),
    foreignKey({
      name: "junior_artifact_previews_conversation_id_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorThreads.conversationId],
    }).onDelete("cascade"),
    // A Conversation delete cascades here.
    index("junior_artifact_previews_conversation_id_idx").on(
      table.conversationId,
    ),
    check(
      "junior_artifact_previews_upstream_url_check",
      sql`${table.upstreamUrl} ~ '^https://'`,
    ),
  ],
);
