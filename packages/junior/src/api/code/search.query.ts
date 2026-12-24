import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { withStatementTimeout } from "@/db/statement-timeout";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias, union } from "drizzle-orm/pg-core";
import { codeChangeUrl, linkedCodeProviders } from "@/chat/plugins/code-links";
import { listedThread } from "@/threads/sql/listed";
import {
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorThreads,
} from "@/db/schema";
import {
  codeChangeSearchDocument,
  codeRepositorySearchDocument,
} from "@/db/schema/code";
import { threadVisibleTo } from "@/threads/membership";
import type { MentionableCodeChange } from "@/chat/code/schema";

const CODE_CHANGE_SEARCH_LIMIT = 8;
const CODE_CHANGE_SEARCH_TERMS = 4;
const CODE_CHANGE_SEARCH_TIMEOUT_MS = 3_000;

const matched = alias(juniorCodeChanges, "matched");
const linked = alias(juniorThreads, "linked_conversation");

export async function readCodeChangeSearchFromSql(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  query: string,
  viewerUserId: string,
): Promise<MentionableCodeChange[]> {
  const number = /^#?(\d+)$/.exec(query.trim())?.[1];
  const terms = number
    ? [number]
    : (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(
        0,
        CODE_CHANGE_SEARCH_TERMS,
      );
  const providers = linkedCodeProviders(app);
  if (terms.length === 0 || providers.length === 0) return [];
  const everyTerm = terms.map((term) => `${term}:*`).join(" & ");
  const anyTerm = terms.map((term) => `${term}:*`).join(" | ");
  const changeDocument = codeChangeSearchDocument(juniorCodeChanges);
  const repositoryDocument = codeRepositorySearchDocument(
    juniorCodeRepositories,
  );
  const textMatch = (condition: SQL) =>
    db
      .select({ id: matched.id })
      .from(matched)
      .innerJoin(
        juniorCodeRepositories,
        eq(juniorCodeRepositories.id, matched.repositoryId),
      )
      .where(
        and(
          condition,
          terms.length > 1
            ? sql`(${codeChangeSearchDocument(matched)} || ${repositoryDocument}) @@ to_tsquery('simple', ${everyTerm})`
            : undefined,
        ),
      );
  const matches = number
    ? and(
        sql`${changeDocument} @@ to_tsquery('simple', ${everyTerm})`,
        sql`${juniorCodeChanges.number}::text like ${`${number}%`}`,
      )
    : inArray(
        juniorCodeChanges.id,
        union(
          textMatch(
            sql`${codeChangeSearchDocument(matched)} @@ to_tsquery('simple', ${anyTerm})`,
          ),
          textMatch(
            sql`${repositoryDocument} @@ to_tsquery('simple', ${anyTerm})`,
          ),
        ),
      );
  const visible = exists(
    db
      .select({ threadId: juniorThreads.threadId })
      .from(linked)
      .innerJoin(
        juniorThreads,
        eq(
          juniorThreads.threadId,
          sql`coalesce(${linked.rootThreadId}, ${linked.threadId})`,
        ),
      )
      .where(
        and(
          sql`${linked.threadId} = any(${juniorCodeChanges.threadIds})`,
          listedThread(),
          threadVisibleTo(juniorThreads, viewerUserId),
        ),
      ),
  );
  const rows = await withStatementTimeout(
    db,
    CODE_CHANGE_SEARCH_TIMEOUT_MS,
    async (tx) => {
      return await tx
        .select({
          number: juniorCodeChanges.number,
          provider: juniorCodeChanges.provider,
          repository: juniorCodeRepositories.name,
          state: juniorCodeChanges.state,
          title: juniorCodeChanges.title,
        })
        .from(juniorCodeChanges)
        .innerJoin(
          juniorCodeRepositories,
          eq(juniorCodeRepositories.id, juniorCodeChanges.repositoryId),
        )
        .where(
          and(matches, inArray(juniorCodeChanges.provider, providers), visible),
        )
        .orderBy(
          ...(number
            ? [desc(sql`${juniorCodeChanges.number}::text = ${number}`)]
            : []),
          desc(
            sql`coalesce(${juniorCodeChanges.lastActivityAt}, ${juniorCodeChanges.openedAt})`,
          ),
          asc(juniorCodeChanges.id),
        )
        .limit(CODE_CHANGE_SEARCH_LIMIT);
    },
  );
  return rows.flatMap(({ provider, ...row }) => {
    const url = codeChangeUrl(app, { ...row, provider });
    return url ? [{ ...row, url }] : [];
  });
}
