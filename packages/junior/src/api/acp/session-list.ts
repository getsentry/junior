import * as acp from "@agentclientprotocol/sdk";
import { and, asc, desc, isNull, like } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import {
  decodeThreadFeedCursor,
  encodeThreadFeedCursor,
  type ThreadFeedCursor,
} from "@/threads/feed-cursor";
import {
  threadActivityCursor,
  threadAfterFeedCursor,
  threadFeedMembershipFilter,
} from "@/threads/feed-filters";
import { ACP_THREAD_PREFIX } from "@/threads/acp-thread-id";
import { listedThread } from "@/threads/sql/listed";

const SESSION_PAGE_SIZE = 50;

export type AcpSessionPage = {
  nextCursor?: string;
  sessions: { sessionId: string; title: string | null; updatedAt: string }[];
};

function parseCursor(value: string): ThreadFeedCursor {
  try {
    return decodeThreadFeedCursor(value);
  } catch {
    throw acp.RequestError.invalidParams({ field: "cursor" });
  }
}

export async function listAcpSessions(
  db: JuniorDatabase,
  args: { cursor?: string | undefined; userId: string },
): Promise<AcpSessionPage> {
  const cursor = args.cursor ? parseCursor(args.cursor) : undefined;
  const rows = await db
    .select({
      activityCursor: threadActivityCursor,
      sessionId: juniorThreads.threadId,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .where(
      and(
        like(juniorThreads.threadId, `${ACP_THREAD_PREFIX}%`),
        listedThread(),
        isNull(juniorThreads.transcriptPurgedAt),
        threadFeedMembershipFilter("active", {
          kind: "viewer",
          userId: args.userId,
        }),
        threadAfterFeedCursor(cursor),
      ),
    )
    .orderBy(desc(juniorThreads.lastActivityAt), asc(juniorThreads.threadId))
    .limit(SESSION_PAGE_SIZE + 1);
  const page = rows.slice(0, SESSION_PAGE_SIZE);
  const last = rows.length > page.length ? page.at(-1) : undefined;
  return {
    sessions: page.map(({ activityCursor, sessionId, title }) => ({
      sessionId,
      title,
      updatedAt: activityCursor,
    })),
    ...(last && {
      nextCursor: encodeThreadFeedCursor({
        at: last.activityCursor,
        threadId: last.sessionId,
      }),
    }),
  };
}
