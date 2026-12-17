import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import {
  ARTIFACT_PUBLISH_STATUSES,
  type ArtifactManifest,
} from "@/artifacts/types";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export const juniorArtifacts = pgTable(
  "junior_artifacts",
  {
    slug: text("slug").primaryKey(),
    ownerUserId: text("owner_user_id"),
    createdAt: timestamptz("created_at").notNull(),
    draftCommitSha: text("draft_commit_sha"),
    draftSavedAt: timestamptz("draft_saved_at"),
  },
  (table) => [
    check(
      "junior_artifacts_draft_check",
      sql`(${table.draftCommitSha} is null) = (${table.draftSavedAt} is null)`,
    ),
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

export const juniorArtifactVersions = pgTable(
  "junior_artifact_versions",
  {
    slug: text("slug").notNull(),
    commitSha: text("commit_sha").notNull(),
    manifest: legacyThreadKeysJsonb("manifest")
      .$type<ArtifactManifest>()
      .notNull(),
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

export const juniorArtifactPreviews = pgTable(
  "junior_artifact_previews",
  {
    slug: text("slug").primaryKey(),
    threadId: text("conversation_id").notNull(),
    sandboxId: text("sandbox_id").notNull(),
    upstreamUrl: text("upstream_url").notNull(),
    checkoutPath: text("checkout_path"),
    updatedAt: timestamptz("updated_at").notNull(),
    draftBuildTree: text("draft_build_tree"),
    draftBuildManifest: legacyThreadKeysJsonb(
      "draft_build_manifest",
    ).$type<ArtifactManifest>(),
    draftBuildStartedAt: timestamptz("draft_build_started_at"),
  },
  (table) => [
    foreignKey({
      name: "junior_artifact_previews_slug_fk",
      columns: [table.slug],
      foreignColumns: [juniorArtifacts.slug],
    }).onDelete("cascade"),
    foreignKey({
      name: "junior_artifact_previews_conversation_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
    }).onDelete("cascade"),
    index("junior_artifact_previews_conversation_id_idx").on(table.threadId),
    check(
      "junior_artifact_previews_upstream_url_check",
      sql`${table.upstreamUrl} ~ '^https://'`,
    ),
    check(
      "junior_artifact_previews_draft_build_check",
      sql`(${table.draftBuildTree} is null) = (${table.draftBuildManifest} is null) and (${table.draftBuildTree} is null) = (${table.draftBuildStartedAt} is null) and (${table.draftBuildTree} is null or ${table.draftBuildTree} ~ '^[0-9a-f]{40}$')`,
    ),
  ],
);

export const juniorArtifactPublishes = pgTable(
  "junior_artifact_publishes",
  {
    slug: text("slug").primaryKey(),
    id: text("id").notNull(),
    threadId: text("conversation_id").notNull(),
    requestedByUserId: text("requested_by_user_id").notNull(),
    status: text("status", { enum: ARTIFACT_PUBLISH_STATUSES }).notNull(),
    error: text("error"),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "junior_artifact_publishes_slug_fk",
      columns: [table.slug],
      foreignColumns: [juniorArtifacts.slug],
    }).onDelete("cascade"),
    foreignKey({
      name: "junior_artifact_publishes_conversation_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
    }).onDelete("cascade"),
    foreignKey({
      name: "junior_artifact_publishes_requested_by_user_fk",
      columns: [table.requestedByUserId],
      foreignColumns: [juniorUsers.id],
    }).onDelete("cascade"),
    index("junior_artifact_publishes_conversation_id_idx").on(table.threadId),
    index("junior_artifact_publishes_requested_by_user_id_idx").on(
      table.requestedByUserId,
    ),
    check(
      "junior_artifact_publishes_status_check",
      sql`${table.status} in ('queued', 'running', 'published', 'failed')`,
    ),
  ],
);
