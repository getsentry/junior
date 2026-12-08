import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/core/fan-out";
import type { SlackAdapter } from "@chat-adapter/slack";
import { eq } from "drizzle-orm";
import { isConversationDeliveryPaused } from "@/conversations/delivery-pause";
import { runBestEffort } from "@/chat/logging";
import { withLock } from "@/chat/state/locks";
import {
  getInboxItem,
  readLatestInboxItem,
  type InboxItem,
} from "@/inbox/store";
import { readSubjectLinks, subjectKey } from "@/inbox/subject-links";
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

async function resolveCardSlackThread(
  app: Pick<AppContext, "stores">,
  conversationId: string,
): Promise<CardSlackThread | undefined> {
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
      // A card without a row never changes, so remove it.
      await deleteSlackMessage(app, {
        channelId: slackThread.channelId,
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
            resolveCardSlackThread(app, conversationId),
          );
          const slackThreadOf = (conversationId: string) =>
            resolved[conversationIds.indexOf(conversationId)];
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
          // A detached thread gets no new card. A card that it already has
          // still changes in place, so it does not show a stale state.
          const missing = (
            await mapBounded(uncarded, async (slackThread) =>
              (await isConversationDeliveryPaused(
                app,
                slackThread.conversationId,
              ))
                ? []
                : [slackThread],
            )
          ).flat();
          // The item stores no link: a code change subject reads it from
          // the code change records. A question has none.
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
                shown,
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
