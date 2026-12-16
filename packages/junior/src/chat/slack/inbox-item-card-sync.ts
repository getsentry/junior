import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import type { SlackAdapter } from "@chat-adapter/slack";
import { and, eq } from "drizzle-orm";
import { inboxItemQuestion } from "@/inbox/request";
import { setLeadStatus } from "@/chat/providers/slack/lead-signals";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";
import { runBestEffort } from "@/chat/logging";
import { withLock } from "@/chat/state/locks";
import {
  getInboxItem,
  readLatestInboxItem,
  type InboxItem,
} from "@/inbox/store";
import { readSubjectLinks, subjectKey } from "@/inbox/subject-links";
import { resolveThreadRouting } from "@/chat/services/turn-session-routing";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  deleteSlackMessage,
  // ast-grep-ignore: no-raw-slack-turn-post -- inbox item card that changes in place, not reply text
  postSlackMessage,
  updateSlackMessage,
} from "@/chat/slack/outbound";
import { resolveSlackReplyTarget } from "@/chat/slack/reply";
import {
  buildHiddenSlackInboxItemCard,
  buildSlackInboxItemCard,
} from "@/chat/slack/inbox-item-card";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { findSlackThreadOwnerId } from "@/chat/slack/thread-owner";
import { juniorInboxItemSlackCards, juniorLeadRequests } from "@/db/schema";

type CardRow = typeof juniorInboxItemSlackCards.$inferSelect;

interface CardSlackThread {
  channelId: string;
  conversationId: string;
  teamId: string;
  threadTs: string;
}

function slackThreadKey(slackThread: CardSlackThread): string {
  return `${slackThread.teamId}:${slackThread.channelId}:${slackThread.threadTs}`;
}

async function inWorkspace(
  app: Pick<AppContext, "state">,
  teamId: string,
  getSlackAdapter: (() => SlackAdapter) | undefined,
  task: () => Promise<void>,
): Promise<void> {
  if (!getSlackAdapter) return await task();
  await runWithSlackInstallation(app, {
    adapter: getSlackAdapter(),
    installation: { teamId },
    task,
  });
}

async function updateCard(
  app: Pick<AppContext, "config" | "plugins" | "state" | "sql">,
  item: InboxItem,
  subjectUrl: string | undefined,
  row: CardRow,
  shown: CardSlackThread | undefined,
  getSlackAdapter: (() => SlackAdapter) | undefined,
): Promise<void> {
  const timestamp = parseSlackMessageTs(row.messageTs);
  if (!timestamp) return;
  const card = shown
    ? buildSlackInboxItemCard(app, item, subjectUrl)
    : buildHiddenSlackInboxItemCard(app, item);
  await inWorkspace(app, row.teamId, getSlackAdapter, async () => {
    await updateSlackMessage(app, {
      ...card,
      channelId: row.channelId,
      timestamp,
    });
    // The answer goes to a child, so no new Lead Turn resumes the session.
    if (
      shown &&
      item.answer &&
      inboxItemQuestion(item.request)?.answerToChildId &&
      shown.conversationId === item.owner.id
    ) {
      const [request] = await app.sql
        .db()
        .select({ id: juniorLeadRequests.messageSeq })
        .from(juniorLeadRequests)
        .where(
          and(
            eq(juniorLeadRequests.leadId, shown.conversationId),
            eq(juniorLeadRequests.status, "open"),
          ),
        )
        .limit(1);
      if (request) await setLeadStatus(app, shown, "processing");
    }
  });
}

async function resolveCardSlackThread(
  app: Pick<AppContext, "stores">,
  threadId: string,
): Promise<CardSlackThread | undefined> {
  const routing = await resolveThreadRouting(app, { conversationId: threadId });
  const destination = routing?.destination;
  if (destination?.platform !== "slack") return undefined;
  const thread = resolveSlackReplyTarget({
    destination,
    ...(routing?.location ? { location: routing.location } : undefined),
  });
  if (!thread.threadTs) return undefined;
  return {
    channelId: thread.channelId,
    conversationId: threadId,
    teamId: destination.teamId,
    threadTs: thread.threadTs,
  };
}

async function postCard(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  item: InboxItem,
  subjectUrl: string | undefined,
  slackThread: CardSlackThread,
  getSlackAdapter: (() => SlackAdapter) | undefined,
): Promise<void> {
  await inWorkspace(app, slackThread.teamId, getSlackAdapter, async () => {
    // ast-grep-ignore: no-raw-slack-turn-post -- inbox item card that changes in place, not reply text
    const posted = await postSlackMessage(app, {
      ...buildSlackInboxItemCard(app, item, subjectUrl),
      channelId: slackThread.channelId,
      threadTs: slackThread.threadTs,
    });
    try {
      await app.sql.db().insert(juniorInboxItemSlackCards).values({
        channelId: slackThread.channelId,
        conversationId: slackThread.conversationId,
        itemId: item.id,
        messageTs: posted.ts,
        teamId: slackThread.teamId,
      });
    } catch (error) {
      await deleteSlackMessage(app, {
        channelId: slackThread.channelId,
        timestamp: posted.ts,
      });
      throw error;
    }
  });
}

export async function resolveSlackInboxItemCardThreadId(
  app: Pick<AppContext, "stores">,
  card: {
    channelId: string;
    teamId: string;
    threadTs: string;
  },
): Promise<string> {
  return (
    (await findSlackThreadOwnerId(app, card)) ??
    `slack:${card.channelId}:${card.threadTs}`
  );
}

const SYNC_LOCK_WAIT_MS = 10_000;

export async function syncInboxItemSlackCards(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  args: {
    getSlackAdapter?: (() => SlackAdapter) | undefined;
    item?: InboxItem | undefined;
    itemId: string;
  },
): Promise<void> {
  const { getSlackAdapter, itemId } = args;
  await runBestEffort(
    async () => {
      const attempt = await withLock(
        app.state,
        `inbox-item-slack-cards:${itemId}`,
        async () => {
          const db = app.sql.db();
          const [item, rows] = await Promise.all([
            args.item
              ? readLatestInboxItem(db, args.item)
              : getInboxItem(db, itemId),
            db
              .select()
              .from(juniorInboxItemSlackCards)
              .where(eq(juniorInboxItemSlackCards.itemId, itemId)),
          ]);
          if (!item) return;
          const threadIds = [
            ...new Set([
              ...item.conversationIds,
              ...rows.map((row) => row.conversationId),
            ]),
          ];
          const resolved = await mapBounded(threadIds, (threadId) =>
            resolveCardSlackThread(app, threadId),
          );
          const slackThreadOf = (threadId: string) =>
            resolved[threadIds.indexOf(threadId)];
          const linked = item.conversationIds.map(slackThreadOf);
          const carded = rows.map((row) => slackThreadOf(row.conversationId));
          const linkedSlackThreads = new Map<string, CardSlackThread>();
          for (const slackThread of linked) {
            if (
              slackThread &&
              !linkedSlackThreads.has(slackThreadKey(slackThread))
            ) {
              linkedSlackThreads.set(slackThreadKey(slackThread), slackThread);
            }
          }
          const cardedKeys = new Set(
            carded.flatMap((slackThread) =>
              slackThread ? [slackThreadKey(slackThread)] : [],
            ),
          );
          const uncarded =
            item.status === "open"
              ? [...linkedSlackThreads.values()].filter(
                  (slackThread) => !cardedKeys.has(slackThreadKey(slackThread)),
                )
              : [];
          const missing = (
            await mapBounded(uncarded, async (slackThread) =>
              (await isThreadDeliveryPaused(app, slackThread.conversationId))
                ? []
                : [slackThread],
            )
          ).flat();
          const subjectUrl = (await readSubjectLinks(app, db, [item])).get(
            subjectKey(item.subject),
          );
          const results = await Promise.allSettled([
            ...rows.map((row, index) => {
              const slackThread = carded[index];
              const shown =
                !!slackThread &&
                linkedSlackThreads.has(slackThreadKey(slackThread));
              return updateCard(
                app,
                item,
                subjectUrl,
                row,
                shown ? slackThread : undefined,
                getSlackAdapter,
              );
            }),
            ...missing.map((slackThread) =>
              postCard(app, item, subjectUrl, slackThread, getSlackAdapter),
            ),
          ]);
          const failed = results.find((result) => result.status === "rejected");
          if (failed) throw failed.reason;
        },
        { waitMs: SYNC_LOCK_WAIT_MS },
      );
      if (!attempt.acquired) {
        throw new Error("Another Inbox item card sync held the lock");
      }
    },
    "inbox_item.slack_card.sync.failed",
    { "app.inbox_item.id": itemId },
  );
}
