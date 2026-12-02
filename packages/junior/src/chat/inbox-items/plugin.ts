import type { AppContext } from "@/app/context-types";
import { and, eq, or, sql } from "drizzle-orm";
import { publishAgentUpdate } from "@/chat/conversations/watch-events";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { mapBounded } from "@/chat/fan-out";
import {
  PluginInboxItemOwnerError,
  type PluginInboxItemRecord,
  type PluginInboxItemSubject,
  type PluginInboxItems,
  type PluginReviewNotice,
} from "@sentry/junior-plugin-api";
import { readConversationAccessFromSql } from "@/api/conversations/access";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems } from "@/db/schema";
import type { ShowInboxItem } from "./changes";
import {
  closeInboxItem,
  getOpenInboxItemBySubject,
  insertInboxItem,
  listInboxItemsBySubject,
  ownerConversationId,
  updateInboxItemContent,
  type InboxItem,
  type InboxItemContent,
} from "./store";
import { leaveInboxItem, resetInboxItemPushes } from "./deliveries";
import { InboxItemOwnerMismatchError } from "./owner";
import { hasAssigneeRoles } from "./plugin-dismiss";
import {
  pluginSubjectKind,
  subjectKindActions,
  subjectKindLabel,
  type InboxItemSubject,
} from "./subjects";

/**
 * Resolve the Users to assign. A plugin notice goes only to people in its
 * Conversation, public or private, unless its subject kind has
 * `assigneeRoles`: then a person's role on the object puts them on it.
 * Junior leaves out an Identity without a User, and otherwise a User who
 * is not in the Conversation.
 */
async function assigneeUsers(
  app: Pick<AppContext, "state">,
  db: JuniorDatabase,
  identityIds: readonly string[],
  conversationId: string,
  roles: boolean,
): Promise<Array<{ identityId: string; userId: string }>> {
  const users = await mapBounded(
    [...new Set(identityIds)],
    async (identityId) => {
      const user = (await readIdentityByIdFromSql(app, db, identityId))?.user;
      if (!user) return [];
      if (roles) return [{ identityId, userId: user.id }];
      const access = (
        await readConversationAccessFromSql(db, [conversationId], user)
      ).get(conversationId);
      return access?.isParticipant ? [{ identityId, userId: user.id }] : [];
    },
  );
  return users.flat();
}

/** Whether an upsert would leave the open item as it is. */
function sameContent(item: InboxItem, content: InboxItemContent): boolean {
  const userIds = new Set(item.assignees.map((assignee) => assignee.userId));
  return (
    !item.assignedToEveryone &&
    item.body === content.body &&
    item.kind === content.kind &&
    JSON.stringify(item.request) === JSON.stringify(content.request) &&
    item.conversationIds.length === content.conversationIds.length &&
    userIds.size === content.assigneeUserIds.length &&
    content.assigneeUserIds.every((userId) => userIds.has(userId))
  );
}

/** Why a plugin item closes when nobody on it has an ask now. */
const NOBODY_LEFT_REASON = "Nobody on the item has an ask now.";

/**
 * Return the kind action of a plugin item that closed with a pick of a
 * choice field named `choice`, as items did before kinds defined actions.
 * The picked label names the action by its label or, after the label
 * changed, by its id, as "Resume" names `resume`.
 */
export function legacyChoiceAction(
  app: Pick<AppContext, "plugins">,
  item: InboxItem,
): string | undefined {
  const label = item.answer?.values["choice"]?.[0];
  if (!label) return undefined;
  return subjectKindActions(item.subject.kind, app.plugins).find(
    (action) => action.label === label || action.id === label.toLowerCase(),
  )?.id;
}

/**
 * The stored subject of a plugin item: the plugin's own kind as
 * `<plugin>:<kind>`, so a plugin finds and changes only its own items.
 */
function pluginItemSubject(plugin: string, subject: PluginInboxItemSubject) {
  return { id: subject.id, kind: pluginSubjectKind(plugin, subject.kind) };
}

/** Throw when the plugin's owner table gives the item another Conversation. */
function requireOwner(
  item: Pick<InboxItem, "id" | "owner">,
  conversationId: string,
): void {
  if (ownerConversationId(item) !== conversationId) {
    throw new PluginInboxItemOwnerError(
      `Inbox item ${item.id} belongs to another Conversation than ${conversationId}`,
    );
  }
}

/** The close of the open item of a plugin's subject in one Conversation. */
interface PluginInboxItemClose {
  conversationId: string;
  reason: string;
  subject: PluginInboxItemSubject;
  status: "done" | "dismissed";
}

/**
 * Close the open items of a plugin's subjects, each of which belongs to its
 * Conversation, with one read of the open items. Return the ids of the
 * items that closed; a subject with no open item closes nothing. Pass a
 * transaction to save the closes together. The caller shows the items after
 * the write.
 */
export async function closePluginInboxItems(
  db: JuniorDatabase,
  plugin: string,
  closes: readonly PluginInboxItemClose[],
): Promise<string[]> {
  if (closes.length === 0) return [];
  const subjectKey = (subject: InboxItemSubject) =>
    `${subject.kind}\n${subject.id}`;
  const rows = await db
    .select({
      id: juniorInboxItems.id,
      owner: { id: juniorInboxItems.ownerId, kind: juniorInboxItems.ownerKind },
      subjectId: juniorInboxItems.subjectId,
      subjectKind: juniorInboxItems.subjectKind,
    })
    .from(juniorInboxItems)
    .where(
      and(
        or(
          ...closes.map((close) => {
            const subject = pluginItemSubject(plugin, close.subject);
            return and(
              eq(juniorInboxItems.subjectKind, subject.kind),
              eq(juniorInboxItems.subjectId, subject.id),
            );
          }),
        ),
        eq(juniorInboxItems.status, "open"),
      ),
    );
  // An item whose owner row is gone, such as a purged Conversation's, has
  // nobody to show it to, so it stays as it is.
  const open = new Map(
    rows.flatMap(({ owner, ...row }) =>
      owner.id
        ? [
            [
              subjectKey({ id: row.subjectId, kind: row.subjectKind }),
              { id: row.id, owner: { id: owner.id, kind: owner.kind } },
            ] as const,
          ]
        : [],
    ),
  );
  const closed: string[] = [];
  /* oxlint-disable no-await-in-loop -- Only open items close, one at a time, in the caller's transaction. */
  for (const close of closes) {
    const key = subjectKey(pluginItemSubject(plugin, close.subject));
    const item = open.get(key);
    if (!item) continue;
    requireOwner(item, close.conversationId);
    // A repeated subject finds its item closed, as a second close would.
    open.delete(key);
    const done = await closeInboxItem(db, {
      id: item.id,
      nowMs: Date.now(),
      reason: close.reason,
      status: close.status,
    });
    if (done) closed.push(item.id);
  }
  /* oxlint-enable no-await-in-loop */
  return closed;
}

/**
 * Close the open item of a plugin's subject, which belongs to the
 * Conversation. Return the id of the item that closed, or undefined when no
 * item was open.
 */
export async function closePluginInboxItem(
  db: JuniorDatabase,
  args: PluginInboxItemClose & { plugin: string },
): Promise<string | undefined> {
  const [closed] = await closePluginInboxItems(db, args.plugin, [args]);
  return closed;
}

/**
 * Connect a plugin to the Inbox for one Conversation. Each item has one of
 * the plugin's registered subject kinds, stored as `<plugin>:<kind>`, so a
 * plugin changes only its own items, and agents cannot change them. A
 * change sends no message to the Conversation. It only shows the new state
 * through `show`. The plugin's owner table names the Conversation that owns
 * each item, and its Destination sets who can see the item.
 */
export function createPluginInboxItems(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversationId: string;
    plugin: string;
    show: ShowInboxItem;
  },
): PluginInboxItems {
  const { conversationId, show } = args;
  /**
   * Write one notice, and return the item it changed and whether the
   * Conversation now waits on it.
   */
  const write = async (
    db: JuniorDatabase,
    notice: PluginReviewNotice,
    subject: InboxItemSubject,
  ): Promise<{ itemId: string; waitText?: string } | undefined> => {
    const existing = await getOpenInboxItemBySubject(db, subject);
    if (existing) requireOwner(existing, conversationId);
    const roles = hasAssigneeRoles(app, { subject });
    const [withAsk, asked] = await Promise.all([
      assigneeUsers(app, db, notice.assigneeIdentityIds, conversationId, roles),
      assigneeUsers(app, db, notice.askedIdentityIds, conversationId, roles),
    ]);
    // A person joins only with the event that gives them an ask. The
    // others with an ask stay only when they are on the item already, so
    // a person who left does not come back until a new ask.
    const current = new Set(
      existing?.assignees.map((assignee) => assignee.userId),
    );
    const askedNow = new Set(asked.map((user) => user.userId));
    const userIds = withAsk
      .map((user) => user.userId)
      .filter((userId) => askedNow.has(userId) || current.has(userId));
    // The item closes when nobody is left: everyone with an ask left it,
    // or everyone who was on it no longer has one. One for nobody Junior
    // knows, such as a person with no linked account, stays open with no
    // assignees, unless roles put people on it: then it needs a person.
    if (
      userIds.length === 0 &&
      (roles || withAsk.length > 0 || current.size > 0)
    ) {
      if (!existing) return undefined;
      const itemId = await closePluginInboxItem(db, {
        conversationId,
        plugin: args.plugin,
        reason: NOBODY_LEFT_REASON,
        status: "done",
        subject: notice.subject,
      });
      return itemId ? { itemId } : undefined;
    }
    const content: InboxItemContent = {
      assignedToEveryone: false,
      assigneeUserIds: userIds,
      body: notice.body,
      conversationIds: [
        ...new Set([conversationId, ...(existing?.conversationIds ?? [])]),
      ],
      // An item that waits on its assignees is an action: it needs them.
      // So is one whose kind has actions, such as Resume.
      kind:
        notice.waitsOnAssignees ||
        subjectKindActions(subject.kind, app.plugins).length > 0
          ? "action"
          : "notice",
      // The item's name comes from its subject (`subject-heads.ts`).
      title: "",
      subject,
    };
    // A plugin may show the same item on each event. One with no change
    // and no new ask writes nothing and shows nothing.
    if (existing && askedNow.size === 0 && sameContent(existing, content)) {
      return undefined;
    }
    let itemId: string;
    // False when the item closed after the read above. A closed item does
    // not make the Conversation wait.
    let open = true;
    if (existing) {
      open = await updateInboxItemContent(db, {
        ...content,
        id: existing.id,
        nowMs: Date.now(),
      });
      itemId = existing.id;
      if (open) {
        const kept = new Set(userIds);
        await leaveInboxItem(db, {
          itemId,
          nowMs: Date.now(),
          userIds: [...current].filter((userId) => !kept.has(userId)),
        });
        // A new ask on the same item pushes it to that person again, also
        // to a person who left it and now joins again.
        await resetInboxItemPushes(db, {
          itemId,
          userIds: userIds.filter((userId) => askedNow.has(userId)),
        });
      }
    } else {
      const item = await insertInboxItem(app, db, {
        ...content,
        owner: { id: conversationId, kind: "conversation" },
        nowMs: Date.now(),
      }).catch((error: unknown) => {
        // The subject names another owner, as `requireOwner` checks for an
        // item that exists.
        if (!(error instanceof InboxItemOwnerMismatchError)) throw error;
        throw new PluginInboxItemOwnerError(error.message);
      });
      // Undefined means another writer added the item first.
      if (!item) return undefined;
      itemId = item.id;
    }
    // An action item means the Conversation waits on a person, also when
    // an update makes a notice an action.
    return open && content.kind === "action"
      ? { itemId, waitText: content.body }
      : { itemId };
  };
  return {
    async history(subject) {
      const items = await listInboxItemsBySubject(
        app.sql.db(),
        pluginItemSubject(args.plugin, subject),
      );
      // The subject names the owner, so one check covers every item.
      if (items[0]) requireOwner(items[0], conversationId);
      return items.map((item) => {
        const record: PluginInboxItemRecord = {
          id: item.id,
          status: item.status,
        };
        const action = item.closeAction ?? legacyChoiceAction(app, item);
        if (action) record.action = action;
        if (item.closedAt) record.closedAtMs = item.closedAt.getTime();
        return record;
      });
    },
    async upsert(notice) {
      const subject = pluginItemSubject(args.plugin, notice.subject);
      if (!subjectKindLabel(subject.kind, app.plugins)) {
        throw new Error(
          `Plugin "${args.plugin}" has no inbox subject kind "${notice.subject.kind}"`,
        );
      }
      // Upserts of one subject run one at a time. Each one then reads the
      // assignees that the one before it wrote, so none drops another's
      // ask, and a second add of the item updates the first.
      const changed = await app.sql.db().transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`junior:inbox-item-subject:${subject.kind}:${subject.id}`}))`,
        );
        return await write(tx, notice, subject);
      });
      if (!changed) return;
      await show(changed.itemId);
      // The Event key is the item, so a later update of the same action
      // does not report it again.
      const { waitText } = changed;
      if (waitText !== undefined) {
        await publishAgentUpdate(
          app,
          conversationId,
          { type: "waiting", inboxItemId: changed.itemId },
          {
            queue: createVercelConversationWorkQueue(app),
            update: async () => ({ status: "waiting", text: waitText }),
          },
        );
      }
    },
    async close(input) {
      const itemId = await closePluginInboxItem(app.sql.db(), {
        ...input,
        conversationId,
        plugin: args.plugin,
      });
      if (!itemId) return false;
      await show(itemId);
      return true;
    },
  };
}
