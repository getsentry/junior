import type { User } from "@sentry/junior-plugin-api";
import type { ThreadReportEvent } from "@/threads/schema/thread";
import { transcriptEntriesFromReportEvents } from "@/threads/transcript-entries";
import { generateCatchUp } from "@/chat/catch-up/generate";
import type { AppContext } from "@/app/context-types";
import { completeText } from "@/chat/core-model";
import { throwApiError } from "@/api/http";
import type { ThreadCatchUp, ThreadCatchUpBody } from "./schema/catch-up";
import { readThreadAccessFromSql } from "./access";
import { readThreadEventPage } from "./event-page";

const EVENT_PAGE_SIZE = 250;
// The model keeps only the newest rows that fit its input, so rows older
// than this would be read and then dropped.
const MAX_EVENTS = 1_000;

async function readUnreadEvents(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  threadId: string,
  range: ThreadCatchUpBody,
): Promise<{ events: ThreadReportEvent[]; omittedEarlierRows: boolean }> {
  const pages: ThreadReportEvent[][] = [];
  let count = 0;
  let beforeSeq: number | undefined = range.throughSeq + 1;
  while (beforeSeq !== undefined && beforeSeq > range.afterSeq + 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each page reads back from the oldest row of the page before.
    const page = await readThreadEventPage(app, {
      beforeSeq,
      canExposePayload: true,
      conversationId: threadId,
      limit: EVENT_PAGE_SIZE,
    });
    const unread = page.events.filter((event) => event.seq > range.afterSeq);
    pages.unshift(unread);
    count += unread.length;
    if (unread.length < page.events.length) break;
    if (count >= MAX_EVENTS) {
      return { events: pages.flat(), omittedEarlierRows: true };
    }
    beforeSeq = page.previousSeq;
  }
  return { events: pages.flat(), omittedEarlierRows: false };
}

/**
 * Summarize what happened in one Conversation after the viewer's read
 * position. It runs only on request, because each reader stops at a different
 * place and nothing is stored to share.
 */
export async function catchUpOnThread(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  viewer: User,
  threadId: string,
  range: ThreadCatchUpBody,
  modelId: string,
): Promise<ThreadCatchUp> {
  const thread = await app.stores.conversations.get({
    conversationId: threadId,
  });
  if (!thread) throwApiError(404, "Conversation not found.");
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  if (!access.get(threadId)?.canViewPrivateContent) {
    throwApiError(403, "You do not have access to this conversation.");
  }

  const { events, omittedEarlierRows } = await readUnreadEvents(
    app,
    threadId,
    range,
  );
  const entries = transcriptEntriesFromReportEvents(events);
  if (entries.length === 0) {
    throwApiError(404, "No unread messages to summarize.");
  }

  return await generateCatchUp(app, {
    completeText,
    conversationId: threadId,
    // The Conversation pays for its catch-up.
    cost: { conversationId: threadId },
    entries,
    modelId,
    omittedEarlierRows,
    reader: {
      email: viewer.email,
      ...(viewer.displayName ? { name: viewer.displayName } : undefined),
    },
    ...(thread.title ? { title: thread.title } : undefined),
  });
}
