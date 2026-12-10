import { randomUUID } from "node:crypto";
import {
  and,
  arrayOverlaps,
  eq,
  inArray,
  lt,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  codeChangeFilterSchema,
  codeChangeInputSchema,
  codeRepositoryInputSchema,
  type CodeChange,
  type CodeChangeFilter,
  type CodeChangeInput,
  type CodeRepositoryInput,
} from "@sentry/junior-plugin-api";
import { setSpanAttributes } from "@/chat/logging";
import type { JuniorDatabase } from "@/db/db";
import { isAnnotated } from "@/chat/plugins/annotations";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";

/**
 * Record the name of one code repository as the provider has it at
 * `updatedAt`, and return its id. An older update keeps the stored name.
 */
export async function recordCodeRepository(
  db: JuniorDatabase,
  provider: string,
  input: CodeRepositoryInput,
): Promise<string> {
  const repository = codeRepositoryInputSchema.parse(input);
  const repositories = await db
    .insert(juniorCodeRepositories)
    .values({
      id: randomUUID(),
      name: repository.name,
      provider,
      providerId: repository.providerId,
      updatedAt: repository.updatedAt,
    })
    .onConflictDoUpdate({
      target: [
        juniorCodeRepositories.provider,
        juniorCodeRepositories.providerId,
      ],
      set: {
        name: repository.name,
        updatedAt: repository.updatedAt,
      },
      where: lte(juniorCodeRepositories.updatedAt, repository.updatedAt),
    })
    .returning({ id: juniorCodeRepositories.id });
  const existingRepositories = repositories[0]
    ? []
    : await db
        .select({ id: juniorCodeRepositories.id })
        .from(juniorCodeRepositories)
        .where(
          and(
            eq(juniorCodeRepositories.provider, provider),
            eq(juniorCodeRepositories.providerId, repository.providerId),
          ),
        )
        .limit(1);
  const repositoryId = repositories[0]?.id ?? existingRepositories[0]?.id;
  if (!repositoryId) {
    throw new Error("Code repository upsert returned no row");
  }
  return repositoryId;
}

/**
 * The stored values of a text array column with the given values added,
 * once each and sorted. With no values, the column keeps its value.
 */
function withAddedValues(
  column: AnyPgColumn,
  values: readonly string[],
): SQL<string[]> | AnyPgColumn {
  if (values.length === 0) return column;
  const added = sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
  return sql<string[]>`ARRAY(
    SELECT DISTINCT value
    FROM unnest(${column} || ARRAY[${added}]::text[]) AS value
    ORDER BY value
  )`;
}

/** Record the latest details for one code change that Junior opened. */
export async function recordCodeChange(
  db: JuniorDatabase,
  provider: string,
  input: CodeChangeInput,
): Promise<void> {
  const change = codeChangeInputSchema.parse(input);
  // Each provider event records the change again. These ids count distinct
  // code changes.
  setSpanAttributes({
    "vcs.change.id": String(change.number),
    "vcs.change.state": change.state,
    "vcs.provider.name": provider,
    "vcs.repository.name": change.repository.name,
  });
  const repositoryId = await recordCodeRepository(db, provider, {
    ...change.repository,
    updatedAt: change.updatedAt,
  });

  const values = {
    closedAt: change.closedAt ?? null,
    conversationIds: withAddedValues(
      juniorCodeChanges.conversationIds,
      change.conversationIds,
    ),
    ...(change.draft === undefined ? undefined : { draft: change.draft }),
    mergedAt: change.mergedAt ?? null,
    number: change.number,
    openedAt: change.openedAt,
    // An Annotation may have named the code change first.
    openedByJunior: true,
    repositoryId,
    state: change.state,
    ...(change.title ? { title: change.title } : undefined),
    updatedAt: change.updatedAt,
  };
  await db
    .insert(juniorCodeChanges)
    .values({
      ...values,
      conversationIds: change.conversationIds,
      id: randomUUID(),
      provider,
      providerId: change.providerId,
    })
    .onConflictDoUpdate({
      target: [juniorCodeChanges.provider, juniorCodeChanges.providerId],
      set: values,
      where: lte(juniorCodeChanges.updatedAt, change.updatedAt),
    });
}

/**
 * Record the latest state of one code change for the cards of its
 * Annotations. It updates a stored code change, and adds one only when an
 * Annotation of `subjectKinds` names it. An older update changes nothing.
 */
export async function recordAnnotatedCodeChange(
  db: JuniorDatabase,
  provider: string,
  subjectKinds: readonly string[],
  input: CodeChangeInput,
): Promise<void> {
  const change = codeChangeInputSchema.parse(input);
  const changes = juniorCodeChanges;
  const state = {
    closedAt: change.closedAt ?? null,
    ...(change.draft === undefined ? undefined : { draft: change.draft }),
    mergedAt: change.mergedAt ?? null,
    state: change.state,
    ...(change.title ? { title: change.title } : undefined),
    updatedAt: change.updatedAt,
  };
  const stored = await db
    .select({ id: changes.id })
    .from(changes)
    .where(
      and(
        eq(changes.provider, provider),
        eq(changes.providerId, change.providerId),
      ),
    )
    .limit(1);
  if (
    stored.length === 0 &&
    !(await isAnnotated(db, subjectKinds, change.providerId))
  ) {
    return;
  }
  // As `recordCodeChange` does, so a renamed repository moves its links.
  const repositoryId = await recordCodeRepository(db, provider, {
    ...change.repository,
    updatedAt: change.updatedAt,
  });
  await db
    .insert(changes)
    .values({
      ...state,
      id: randomUUID(),
      number: change.number,
      openedAt: change.openedAt,
      openedByJunior: false,
      provider,
      providerId: change.providerId,
      repositoryId,
    })
    .onConflictDoUpdate({
      target: [changes.provider, changes.providerId],
      set: { ...state, repositoryId },
      where: lte(changes.updatedAt, change.updatedAt),
    });
}

/** Move a code change's last activity forward. Older activity is a no-op. */
export async function recordCodeChangeActivity(
  db: JuniorDatabase,
  provider: string,
  input: { at: Date; number: number; repositoryProviderId: string },
): Promise<void> {
  const repository = db
    .select({ id: juniorCodeRepositories.id })
    .from(juniorCodeRepositories)
    .where(
      and(
        eq(juniorCodeRepositories.provider, provider),
        eq(juniorCodeRepositories.providerId, input.repositoryProviderId),
      ),
    );
  await db
    .update(juniorCodeChanges)
    .set({
      // GREATEST skips NULL, so the first activity sets the value.
      lastActivityAt: sql`GREATEST(${juniorCodeChanges.lastActivityAt}, ${input.at.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(juniorCodeChanges.provider, provider),
        inArray(juniorCodeChanges.repositoryId, repository),
        eq(juniorCodeChanges.number, input.number),
      ),
    );
}

/** Add conversation links to an existing code change. */
export async function associateCodeChangeConversations(
  db: JuniorDatabase,
  provider: string,
  input: { conversationIds: string[]; providerId: string },
): Promise<void> {
  if (input.conversationIds.length === 0) return;
  await db
    .update(juniorCodeChanges)
    .set({
      conversationIds: withAddedValues(
        juniorCodeChanges.conversationIds,
        input.conversationIds,
      ),
    })
    .where(
      and(
        eq(juniorCodeChanges.provider, provider),
        eq(juniorCodeChanges.providerId, input.providerId),
      ),
    );
}

/** Credit people as requesters of an existing code change. */
export async function associateCodeChangeRequesters(
  db: JuniorDatabase,
  provider: string,
  input: { identityIds: string[]; providerId: string },
): Promise<void> {
  if (input.identityIds.length === 0) return;
  await db
    .update(juniorCodeChanges)
    .set({
      requesterIdentityIds: withAddedValues(
        juniorCodeChanges.requesterIdentityIds,
        input.identityIds,
      ),
    })
    .where(
      and(
        eq(juniorCodeChanges.provider, provider),
        eq(juniorCodeChanges.providerId, input.providerId),
      ),
    );
}

/**
 * List one provider's code changes that Junior opened and that match every
 * part of the filter, oldest update first, in one query.
 */
export async function listCodeChanges(
  db: JuniorDatabase,
  provider: string,
  input: CodeChangeFilter,
): Promise<CodeChange[]> {
  const filter = codeChangeFilterSchema.parse(input);
  const changes = juniorCodeChanges;
  const repositories = juniorCodeRepositories;
  const rows = await db
    .select({
      closedAt: changes.closedAt,
      conversationIds: changes.conversationIds,
      mergedAt: changes.mergedAt,
      number: changes.number,
      providerId: changes.providerId,
      repositoryName: repositories.name,
      repositoryProviderId: repositories.providerId,
      state: changes.state,
      title: changes.title,
    })
    .from(changes)
    .innerJoin(repositories, eq(repositories.id, changes.repositoryId))
    .where(
      and(
        eq(changes.provider, provider),
        eq(changes.openedByJunior, true),
        filter.conversationIds
          ? arrayOverlaps(changes.conversationIds, filter.conversationIds)
          : undefined,
        filter.providerIds
          ? inArray(changes.providerId, filter.providerIds)
          : undefined,
        filter.repository
          ? sql`lower(${repositories.name}) = ${filter.repository.name.toLowerCase()}`
          : undefined,
        filter.repository?.numbers
          ? inArray(changes.number, filter.repository.numbers)
          : undefined,
        filter.state ? eq(changes.state, filter.state) : undefined,
        filter.updatedBefore
          ? lt(changes.updatedAt, filter.updatedBefore)
          : undefined,
      ),
    )
    .orderBy(changes.updatedAt, changes.id);
  return rows.map((row) => ({
    closedAt: row.closedAt ?? undefined,
    conversationIds: row.conversationIds,
    mergedAt: row.mergedAt ?? undefined,
    number: row.number,
    providerId: row.providerId,
    repository: {
      name: row.repositoryName,
      providerId: row.repositoryProviderId,
    },
    state: row.state,
    ...(row.title ? { title: row.title } : undefined),
  }));
}
