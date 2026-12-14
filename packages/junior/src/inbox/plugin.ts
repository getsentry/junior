import type { AppContext } from "@/app/context-types";
import { and, eq, or, sql } from "drizzle-orm";
import { publishAgentUpdate } from "@/threads/watch-events";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { mapBounded } from "@/fan-out";
import {
  PluginInboxItemOwnerError,
  type PluginInboxItemRecord,
  type PluginInboxItemSubject,
  type PluginInboxItems,
  type PluginReviewNotice,
} from "@sentry/junior-plugin-api";
import { readThreadAccessFromSql } from "@/threads/access";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems } from "@/db/schema";
import type { ShowInboxItem } from "./changes";
import {
  getOpenInboxItemBySubject,
  insertInboxItem,
  listInboxItemsBySubject,
  ownerThreadId,
  updateInboxItemContent,
  type InboxItem,
  type InboxItemContent,
} from "./store";
import { closeInboxItem } from "./close";
import { leaveInboxItem, resetInboxItemPushes } from "./deliveries";
import { InboxItemOwnerMismatchError } from "./owner";
import { hasAssigneeRoles } from "./plugin-dismiss";
import {
  pluginSubjectKind,
  subjectKindActions,
  subjectKindLabel,
  type InboxItemSubject,
} from "./subjects";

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
        await readThreadAccessFromSql(db, [conversationId], user)
      ).get(conversationId);
      return access?.isParticipant ? [{ identityId, userId: user.id }] : [];
    },
  );
  return users.flat();
}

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

const NOBODY_LEFT_REASON = "Nobody on the item has an ask now.";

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

function pluginItemSubject(plugin: string, subject: PluginInboxItemSubject) {
  return { id: subject.id, kind: pluginSubjectKind(plugin, subject.kind) };
}

function requireOwner(
  item: Pick<InboxItem, "id" | "owner">,
  conversationId: string,
): void {
  if (ownerThreadId(item) !== conversationId) {
    throw new PluginInboxItemOwnerError(
      `Inbox item ${item.id} belongs to another Conversation than ${conversationId}`,
    );
  }
}

interface PluginInboxItemClose {
  conversationId: string;
  reason: string;
  subject: PluginInboxItemSubject;
  status: "done" | "dismissed";
}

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

export async function closePluginInboxItem(
  db: JuniorDatabase,
  args: PluginInboxItemClose & { plugin: string },
): Promise<string | undefined> {
  const [closed] = await closePluginInboxItems(db, args.plugin, [args]);
  return closed;
}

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
    const current = new Set(
      existing?.assignees.map((assignee) => assignee.userId),
    );
    const askedNow = new Set(asked.map((user) => user.userId));
    const userIds = withAsk
      .map((user) => user.userId)
      .filter((userId) => askedNow.has(userId) || current.has(userId));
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
      kind:
        notice.waitsOnAssignees ||
        subjectKindActions(subject.kind, app.plugins).length > 0
          ? "action"
          : "notice",
      subject,
    };
    if (existing && askedNow.size === 0 && sameContent(existing, content)) {
      return undefined;
    }
    let itemId: string;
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
        if (!(error instanceof InboxItemOwnerMismatchError)) throw error;
        throw new PluginInboxItemOwnerError(error.message);
      });
      if (!item) return undefined;
      itemId = item.id;
    }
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
      const changed = await app.sql.db().transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`junior:inbox-item-subject:${subject.kind}:${subject.id}`}))`,
        );
        return await write(tx, notice, subject);
      });
      if (!changed) return;
      await show(changed.itemId);
      const { waitText } = changed;
      if (waitText !== undefined) {
        await publishAgentUpdate(
          app,
          conversationId,
          { type: "waiting", inboxItemId: changed.itemId },
          {
            queue: createVercelThreadWorkQueue(app),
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
