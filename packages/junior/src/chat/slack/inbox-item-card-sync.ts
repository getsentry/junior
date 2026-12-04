import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import type { SlackAdapter } from "@chat-adapter/slack";
import { eq } from "drizzle-orm";
import { isConversationDeliveryPaused } from "@/chat/conversations/delivery-pause";
import { runBestEffort } from "@/chat/logging";
import { withLock } from "@/chat/state/locks";
import {
  getInboxItem,
  readLatestInboxItem,
  type InboxItem,
} from "@/chat/inbox-items/store";
import { readSubjectLinks, subjectKey } from "@/chat/inbox-items/subject-links";
import { resolveConversationRouting } from "@/chat/services/turn-session-routing";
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
import { juniorInboxItemSlackCards } from "@/db/schema";

type CardRow = typeof juniorInboxItemSlackCards.$inferSelect;

/** The Slack thread where one Conversation shows its cards. */
interface CardThread {
  channelId: string;
  conversationId: string;
  teamId: string;
  threadTs: string;
}

function threadKey(thread: CardThread): string {
  return `${thread.teamId}:${thread.channelId}:${thread.threadTs}`;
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
  app: Pick<AppContext, "config" | "plugins" | "state">,
  item: InboxItem,
  subjectUrl: string | undefined,
  row: CardRow,
  shown: boolean,
  getSlackAdapter: (() => SlackAdapter) | undefined,
): Promise<void> {
  const timestamp = parseSlackMessageTs(row.messageTs);
  if (!timestamp) return;
  const card = shown
    ? buildSlackInboxItemCard(app, item, subjectUrl)
    : buildHiddenSlackInboxItemCard(app, item);
  await inWorkspace(app, row.teamId, getSlackAdapter, () =>
    updateSlackMessage(app, { ...card, channelId: row.channelId, timestamp }),
  );
}

async function resolveCardThread(
  app: Pick<AppContext, "stores">,
  conversationId: string,
): Promise<CardThread | undefined> {
  // An Automation run can own a Slack thread with an id that is not a Slack
  // thread id, and a child agent shares the thread of its parent. So the
  // thread comes from the Conversation routing.
  const routing = await resolveConversationRouting(app, { conversationId });
  const destination = routing?.destination;
  if (destination?.platform !== "slack") return undefined;
  const thread = resolveSlackReplyTarget({
    destination,
    ...(routing?.location ? { location: routing.location } : undefined),
  });
  // A card belongs in the thread of its Conversation, never at channel top.
  if (!thread.threadTs) return undefined;
  return {
    channelId: thread.channelId,
    conversationId,
    teamId: destination.teamId,
    threadTs: thread.threadTs,
  };
}

async function postCard(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  item: InboxItem,
  subjectUrl: string | undefined,
  thread: CardThread,
  getSlackAdapter: (() => SlackAdapter) | undefined,
): Promise<void> {
  await inWorkspace(app, thread.teamId, getSlackAdapter, async () => {
    // ast-grep-ignore: no-raw-slack-turn-post -- inbox item card that changes in place, not reply text
    const posted = await postSlackMessage(app, {
      ...buildSlackInboxItemCard(app, item, subjectUrl),
      channelId: thread.channelId,
      threadTs: thread.threadTs,
    });
    try {
      await app.sql.db().insert(juniorInboxItemSlackCards).values({
        channelId: thread.channelId,
        conversationId: thread.conversationId,
        itemId: item.id,
        messageTs: posted.ts,
        teamId: thread.teamId,
      });
    } catch (error) {
      // A card without a row never changes, so remove it.
      await deleteSlackMessage(app, {
        channelId: thread.channelId,
        timestamp: posted.ts,
      });
      throw error;
    }
  });
}

/**
 * Return the Conversation that a card click acts for: the Conversation that
 * gets Slack input in the card thread, the same as for a typed reply.
 */
export async function resolveSlackInboxItemCardConversationId(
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

// Long enough for the sync that holds the lock to post or change a few cards.
const SYNC_LOCK_WAIT_MS = 10_000;

/**
 * Show the current state of an Inbox item in its linked Slack threads. An
 * open item gets one card in each linked thread that has none and is not
 * detached. Each existing card changes in place. A card in a thread that can
 * no longer show the item loses its content. A closed item posts no new
 * cards. Syncs of one item run one at a time under a state lock, so two
 * syncs cannot post two cards in one thread, and each sync reads the latest
 * item: a passed `item` is read again only when it changed. Cards are
 * optional UI: a failure is logged and never fails the change that caused
 * it. Pass `getSlackAdapter` outside Slack work, such as in the dashboard
 * API, so each card uses the token of its workspace.
 */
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
          // A card is per Slack thread, not per Conversation: a child agent
          // shares the thread of its parent, so an item linked to both shows
          // one card. The row names the Conversation whose routing found the
          // thread.
          const conversationIds = [
            ...new Set([
              ...item.conversationIds,
              ...rows.map((row) => row.conversationId),
            ]),
          ];
          const resolved = await mapBounded(conversationIds, (conversationId) =>
            resolveCardThread(app, conversationId),
          );
          const threadOf = (conversationId: string) =>
            resolved[conversationIds.indexOf(conversationId)];
          const linked = item.conversationIds.map(threadOf);
          const carded = rows.map((row) => threadOf(row.conversationId));
          const linkedThreads = new Map<string, CardThread>();
          for (const thread of linked) {
            if (thread && !linkedThreads.has(threadKey(thread))) {
              linkedThreads.set(threadKey(thread), thread);
            }
          }
          const cardedKeys = new Set(
            carded.flatMap((thread) => (thread ? [threadKey(thread)] : [])),
          );
          const uncarded =
            item.status === "open"
              ? [...linkedThreads.values()].filter(
                  (thread) => !cardedKeys.has(threadKey(thread)),
                )
              : [];
          // A detached thread gets no new card. A card that it already has
          // still changes in place, so it does not show a stale state.
          const missing = (
            await mapBounded(uncarded, async (thread) =>
              (await isConversationDeliveryPaused(app, thread.conversationId))
                ? []
                : [thread],
            )
          ).flat();
          // The item stores no link: a code change subject reads it from
          // the code change records. A question has none.
          const subjectUrl = (await readSubjectLinks(app, db, [item])).get(
            subjectKey(item.subject),
          );
          const results = await Promise.allSettled([
            ...rows.map((row, index) => {
              const thread = carded[index];
              const shown = !!thread && linkedThreads.has(threadKey(thread));
              return updateCard(
                app,
                item,
                subjectUrl,
                row,
                shown,
                getSlackAdapter,
              );
            }),
            ...missing.map((thread) =>
              postCard(app, item, subjectUrl, thread, getSlackAdapter),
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
