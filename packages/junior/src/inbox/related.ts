import type { User } from "@sentry/junior-plugin-api";
import { and, eq, inArray, like, lte, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { readThreadAccessFromSql } from "@/threads/access";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorInboxItemThreads,
  juniorInboxItems,
  juniorQuestions,
} from "@/db/schema";
import { inboxItemVisibleTo, type InboxItemReader } from "@/inbox-items/access";
import { joinInboxItemOwner } from "@/inbox-items/owner";
import { inboxItemTitle, itemQuestion } from "@/inbox-items/question-content";
import { ownerThreadId, type InboxItem } from "@/inbox-items/store";
import {
  inboxItemHeadline,
  readInboxItemHeads,
  type InboxItemHead,
} from "@/inbox-items/subject-heads";
import { subjectKindPlugin } from "@/db/subject";

const RELATED_ITEM_LIMIT = 10;
const RELATED_CANDIDATE_LIMIT = RELATED_ITEM_LIMIT + 1;

export interface RelatedReviewWork {
  threadIds: string[];
  items: Array<{ id: string; title: string }>;
}

type Candidate = {
  createdAt: Date;
  id: string;
  title: string;
};

function candidate<T extends Candidate>(
  row: T,
  heads: ReadonlyMap<string, InboxItemHead>,
): T {
  return {
    ...row,
    title: inboxItemHeadline({ ...heads.get(row.id), title: row.title }),
  };
}

function linkedWork(item: InboxItem): string[] {
  return item.threadIds.filter((id) => id !== ownerThreadId(item));
}

function openVisible(reader: InboxItemReader): SQL {
  return and(
    eq(juniorInboxItems.status, "open"),
    inboxItemVisibleTo(reader, ["open"]),
  )!;
}

function newestInGroup(group: AnyPgColumn) {
  return sql<number>`row_number() over (partition by ${group} order by ${juniorInboxItems.createdAt} desc, ${juniorInboxItems.id} desc)`;
}

const candidateColumns = {
  createdAt: juniorInboxItems.createdAt,
  id: juniorInboxItems.id,
  title: inboxItemTitle.as("title"),
};

function relatedObjects(item: InboxItem): string[] {
  return subjectKindPlugin(item.subject.kind) ? [item.subject.id] : [];
}

export async function readRelatedReviewWork(
  db: JuniorDatabase,
  reader: InboxItemReader,
  viewer: User,
  items: readonly InboxItem[],
): Promise<Map<string, RelatedReviewWork>> {
  const open = items.filter((item) => item.status === "open");
  const objects = [...new Set(open.flatMap(relatedObjects))];
  const linkIds = [...new Set(open.flatMap(linkedWork))];
  const objectRanks = joinInboxItemOwner(
    db
      .select({
        ...candidateColumns,
        subjectId: juniorInboxItems.subjectId,
        rank: newestInGroup(juniorInboxItems.subjectId).as("object_rank"),
      })
      .from(juniorInboxItems)
      .leftJoin(juniorQuestions, itemQuestion)
      .$dynamic(),
  )
    .where(
      and(
        openVisible(reader),
        like(juniorInboxItems.subjectKind, "%:%"),
        inArray(juniorInboxItems.subjectId, objects),
      ),
    )
    .as("object_ranks");
  const linkRanks = joinInboxItemOwner(
    db
      .select({
        ...candidateColumns,
        threadId: juniorInboxItemThreads.threadId,
        rank: newestInGroup(juniorInboxItemThreads.threadId).as("link_rank"),
      })
      .from(juniorInboxItemThreads)
      .innerJoin(
        juniorInboxItems,
        eq(juniorInboxItems.id, juniorInboxItemThreads.itemId),
      )
      .leftJoin(juniorQuestions, itemQuestion)
      .$dynamic(),
  )
    .where(
      and(
        inArray(juniorInboxItemThreads.threadId, linkIds),
        openVisible(reader),
      ),
    )
    .as("link_ranks");
  const [byObject, byLink, access] = await Promise.all([
    objects.length > 0
      ? db
          .select({
            createdAt: objectRanks.createdAt,
            id: objectRanks.id,
            subjectId: objectRanks.subjectId,
            title: objectRanks.title,
          })
          .from(objectRanks)
          .where(lte(objectRanks.rank, RELATED_CANDIDATE_LIMIT))
      : [],
    linkIds.length > 0
      ? db
          .select({
            threadId: linkRanks.threadId,
            createdAt: linkRanks.createdAt,
            id: linkRanks.id,
            title: linkRanks.title,
          })
          .from(linkRanks)
          .where(lte(linkRanks.rank, RELATED_CANDIDATE_LIMIT))
      : [],
    readThreadAccessFromSql(db, linkIds, viewer),
  ]);
  const heads = await readInboxItemHeads(db, [
    ...new Set([...byObject, ...byLink].map((row) => row.id)),
  ]);
  const objectCandidates = byObject.map((row) => candidate(row, heads));
  const linkCandidates = byLink.map((row) => candidate(row, heads));
  const related = new Map<string, RelatedReviewWork>();
  for (const item of open) {
    const about = new Set(relatedObjects(item));
    const work = new Set(linkedWork(item));
    const matches = new Map<string, Candidate>();
    for (const candidate of objectCandidates) {
      if (about.has(candidate.subjectId)) matches.set(candidate.id, candidate);
    }
    for (const candidate of linkCandidates) {
      if (work.has(candidate.threadId)) {
        matches.set(candidate.id, candidate);
      }
    }
    matches.delete(item.id);
    related.set(item.id, {
      threadIds: linkedWork(item).filter(
        (id) => access.get(id)?.canViewPrivateContent === true,
      ),
      items: [...matches.values()]
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            b.id.localeCompare(a.id),
        )
        .slice(0, RELATED_ITEM_LIMIT)
        .map(({ id, title }) => ({ id, title })),
    });
  }
  return related;
}
