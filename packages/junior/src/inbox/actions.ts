import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadsContext } from "@/threads/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { User } from "@sentry/junior-plugin-api";
import { logWarn } from "@/chat/logging";
import type {
  CoreHooksContext,
  InboxSubjectHooks,
} from "@/chat/plugin-hooks/core-registration";
import { mapBounded } from "@/fan-out";
import { InboxItemActionError } from "@/inbox-items/action-error";
import { inboxSubjectHooks } from "./subject-hooks";
import {
  isEmptyUserInputAnswer,
  normalizeUserInputAnswer,
  type UserInputAnswer,
} from "@/questions/user-input-request";
import { deliverInboxItemChange, type InboxItemDelivery } from "./changes";
import type { InboxItemChange } from "./messages";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  canUserReadInboxItem,
  isInboxItemForEveryone,
  isOnlyAssignee,
  isPluginInboxItem,
  hasAssigneeRoles,
} from "@/inbox-items/access";
import { subjectKindActions } from "@/inbox-items/subjects";
import { legacyChoiceAction } from "./plugin";
import { runPluginInboxItemAction } from "./plugin-action";
import { leavePluginInboxItem } from "./plugin-dismiss";
import { matchReplyToInboxItems } from "./reply-match";
import {
  getInboxItem,
  listReplyActionItems,
  INBOX_ITEM_REPLIED_REASON,
  takeInboxItem,
  type InboxItem,
} from "@/inbox-items/store";
import {
  closedInboxItem,
  closeInboxItem,
  type InboxItemClose,
} from "@/inbox-items/close";
import { inboxItemQuestion } from "@/questions/request";

export type InboxItemAction = "take" | "submit" | "dismiss" | "done";

export async function readInboxItemForUser(
  app: Pick<BaseContext, "sql"> & Pick<PluginsContext, "plugins">,
  user: User,
  id: string,
): Promise<InboxItem> {
  const item = await getInboxItem(app.sql.db(), id);
  if (!item || !(await canUserReadInboxItem(app, item, user))) {
    throw new InboxItemActionError("not_found", "Inbox item not found.");
  }
  return item;
}

function closedStatus(
  action: Exclude<InboxItemAction, "take">,
): InboxItemClose["status"] {
  return action === "dismiss" ? "dismissed" : "done";
}

export function reviewItemChange(
  action: InboxItemAction,
  user: User,
): InboxItemChange {
  if (action === "take") return { kind: "taken", user };
  if (action === "submit" || action === "done") {
    return { kind: "submitted", user };
  }
  return { kind: "dismissed", user };
}

function isSameClose(
  item: InboxItem,
  action: Exclude<InboxItemAction, "take">,
  user: User,
  kindAction: string | undefined,
): boolean {
  return (
    item.closeReason !== INBOX_ITEM_REPLIED_REASON &&
    (action === "submit" ? item.answeredBy : item.closedBy)?.userId ===
      user.id &&
    item.status === closedStatus(action) &&
    (action === "submit") === Boolean(item.answer) &&
    item.closeAction === kindAction
  );
}

function submittedAnswer(
  item: InboxItem,
  answer: UserInputAnswer | undefined,
): UserInputAnswer {
  const question = inboxItemQuestion(item.request);
  if (item.kind !== "action" || !question) {
    throw new InboxItemActionError(
      "invalid",
      "Only an action item takes an answer.",
    );
  }
  const normalized = normalizeUserInputAnswer(question, {
    other: answer?.other,
    requestId: item.id,
    values: answer?.values ?? {},
  });
  if (isEmptyUserInputAnswer(normalized)) {
    throw new InboxItemActionError("invalid", "The answer is empty.");
  }
  return normalized;
}

export async function actOnInboxItem(
  app: Pick<BaseContext, "config" | "paths" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "catalog" | "plugins"> &
    SkillsContext &
    SlackWorkspaceContext &
    CoreHooksContext,
  args: {
    action: InboxItemAction;
    answer?: UserInputAnswer;
    delivery: InboxItemDelivery;
    exceptThreadId?: string;
    firstCloseOnly?: boolean;
    id: string;
    kindAction?: string;
    nowMs?: number;
    user: User;
  },
): Promise<InboxItem> {
  const { action, user } = args;
  const nowMs = args.nowMs ?? Date.now();
  const db = app.sql.db();
  const item = await readInboxItemForUser(app, user, args.id);
  const subject = inboxSubjectHooks(app, item.subject.kind);
  if (subject?.close) {
    if (action !== "done" && action !== "dismiss") {
      throw new InboxItemActionError(
        "invalid",
        "This item takes only Done or Dismiss.",
      );
    }
    const closed = await closeSubjectItem(
      app,
      item,
      user,
      nowMs,
      action,
      subject.close,
    );
    await notifyItemHandled(app, closed, user, nowMs);
    return closed;
  }
  const kindAction = action === "done" ? args.kindAction : undefined;
  if (
    action === "done" &&
    !subjectKindActions(item.subject.kind, app.plugins).some(
      (registered) => registered.id === kindAction,
    )
  ) {
    throw new InboxItemActionError("invalid", "This item has no such action.");
  }

  if (action === "take") {
    if (item.status !== "open") {
      throw new InboxItemActionError("conflict", "Inbox item is closed.");
    }
    if (!canActOnInboxItem(item, user.id)) {
      throw new InboxItemActionError(
        "forbidden",
        "Only an assignee can take this item.",
      );
    }
    if (hasAssigneeRoles(app, item)) {
      throw new InboxItemActionError(
        "invalid",
        "Roles on the object set who is on this item.",
      );
    }
    if (
      !isOnlyAssignee(item, user.id) &&
      !(await takeInboxItem(db, { id: item.id, nowMs, userId: user.id }))
    ) {
      throw new InboxItemActionError("conflict", "Inbox item is closed.");
    }
    const taken = await readInboxItemForUser(app, user, item.id);
    await deliverInboxItemChange(app, {
      change: reviewItemChange(action, user),
      delivery: args.delivery,
      exceptThreadId: args.exceptThreadId,
      item: taken,
      nowMs,
    });
    return taken;
  }

  let closed = item;
  let closedNow = false;
  if (
    action === "dismiss" &&
    item.status === "open" &&
    hasAssigneeRoles(app, item)
  ) {
    const left = await leavePluginItemOnDismiss(app, item, user, nowMs);
    if (left !== "close") {
      await deliverInboxItemChange(app, {
        delivery: args.delivery,
        item: left,
        nowMs,
      });
      return left;
    }
  }

  if (!closedNow && item.status === "open") {
    if (!canAnswerInboxItem(app, item, user.id)) {
      throw new InboxItemActionError(
        "forbidden",
        "Only an assignee can act on this item.",
      );
    }
    const answer =
      action === "submit" ? submittedAnswer(item, args.answer) : undefined;
    const close = {
      nowMs,
      status: closedStatus(action),
      ...(answer ? { answer } : undefined),
      ...(kindAction ? { action: kindAction } : undefined),
    };
    closedNow = await closeInboxItem(db, {
      ...close,
      closedByUserId: user.id,
      id: item.id,
    });
    const closer = item.assignees.find(
      (assignee) => assignee.userId === user.id,
    );
    closed =
      closedNow && closer
        ? closedInboxItem(item, close, closer)
        : await readInboxItemForUser(app, user, item.id);
  }
  if (
    args.firstCloseOnly
      ? !closedNow
      : !isSameClose(closed, action, user, kindAction)
  ) {
    throw new InboxItemActionError("conflict", "Inbox item is closed.");
  }
  await notifyItemHandled(app, closed, user, nowMs);
  const pluginAction =
    kindAction ??
    (action === "submit" && isPluginInboxItem(closed)
      ? legacyChoiceAction(app, closed)
      : undefined);
  if (pluginAction) {
    await runPluginInboxItemAction(app, {
      action: pluginAction,
      delivery: args.delivery,
      item: closed,
      nowMs,
    });
  }
  if (action === "submit") {
    await subject?.answered?.({ item: closed, user });
  }
  await deliverInboxItemChange(app, {
    change: reviewItemChange(action, user),
    delivery: args.delivery,
    exceptThreadId: args.exceptThreadId,
    item: closed,
    nowMs,
  });
  return closed;
}

async function leavePluginItemOnDismiss(
  app: Pick<BaseContext, "sql">,
  item: InboxItem,
  user: User,
  nowMs: number,
): Promise<InboxItem | "close"> {
  if (!canActOnInboxItem(item, user.id)) {
    throw new InboxItemActionError(
      "forbidden",
      "Only an assignee can act on this item.",
    );
  }
  const outcome = await leavePluginInboxItem(app, {
    item,
    nowMs,
    userId: user.id,
  });
  if (outcome === "closed") {
    throw new InboxItemActionError("conflict", "Inbox item is closed.");
  }
  if (outcome === "last") return "close";
  const left = await getInboxItem(app.sql.db(), item.id);
  if (!left) {
    throw new InboxItemActionError("not_found", "Inbox item not found.");
  }
  return left;
}

async function notifyItemHandled(
  app: CoreHooksContext,
  item: InboxItem,
  user: User,
  nowMs: number,
): Promise<void> {
  await mapBounded(
    app.coreRegistrations,
    async ({ coreHooks }) =>
      await coreHooks?.inboxItems?.handled?.({ item, nowMs, userId: user.id }),
  );
}

async function closeSubjectItem(
  app: Pick<BaseContext, "sql"> & Pick<PluginsContext, "plugins">,
  item: InboxItem,
  user: User,
  nowMs: number,
  action: "dismiss" | "done",
  closeSubject: NonNullable<InboxSubjectHooks["close"]>,
): Promise<InboxItem> {
  if (item.status === "open") {
    if (!canActOnInboxItem(item, user.id)) {
      throw new InboxItemActionError(
        "forbidden",
        "Only an assignee can act on this item.",
      );
    }
    await closeSubject({
      nowMs,
      status: closedStatus(action),
      subjectId: item.subject.id,
      userId: user.id,
    });
  }
  const closed = await readInboxItemForUser(app, user, item.id);
  if (
    closed.status !== closedStatus(action) ||
    closed.closedBy?.userId !== user.id
  ) {
    throw new InboxItemActionError("conflict", "Inbox item is closed.");
  }
  return closed;
}

function replyAnswers(item: InboxItem, user: User | undefined): boolean {
  if (item.status !== "open") return item.closedBy?.userId === user?.id;
  if (isInboxItemForEveryone(item)) return false;
  return (
    user !== undefined &&
    item.assignees.some((assignee) => assignee.userId === user.id)
  );
}

function messageAnswer(
  item: InboxItem,
  text: string,
): UserInputAnswer | undefined {
  const question = inboxItemQuestion(item.request);
  if (!question) return undefined;
  const answer = normalizeUserInputAnswer(question, {
    other: text,
    requestId: item.id,
    values: {},
  });
  return isEmptyUserInputAnswer(answer) ? undefined : answer;
}

export async function closeInboxItemsAnsweredByReply(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  args: {
    canAnswer?: () => Promise<boolean>;
    threadId: string;
    delivery: InboxItemDelivery;
    nowMs?: number;
    resolveUser: () => Promise<User | undefined>;
    text: string;
  },
): Promise<void> {
  const db = app.sql.db();
  const items = await listReplyActionItems(db, args.threadId);
  if (items.length === 0) return;
  if (args.canAnswer && !(await args.canAnswer())) return;
  const user = await args.resolveUser();
  const nowMs = args.nowMs ?? Date.now();
  const answered = items.filter((candidate) => replyAnswers(candidate, user));
  let matched: Set<string>;
  try {
    matched = await matchReplyToInboxItems(app, {
      threadId: args.threadId,
      items: answered.filter((candidate) => candidate.status === "open"),
      text: args.text,
    });
  } catch (error) {
    logWarn("inbox_item.reply_match.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
      "gen_ai.conversation.id": args.threadId,
    });
    matched = new Set();
  }
  const toDeliver = answered.filter(
    (candidate) => candidate.status !== "open" || matched.has(candidate.id),
  );
  /* oxlint-disable no-await-in-loop -- Close and deliver answered items in order, one at a time. */
  for (const item of toDeliver) {
    let closedItem: InboxItem | undefined = item;
    if (item.status === "open") {
      const answer = messageAnswer(item, args.text);
      const closed = await closeInboxItem(db, {
        ...(answer ? { answer } : undefined),
        id: item.id,
        nowMs,
        reason: INBOX_ITEM_REPLIED_REASON,
        status: "done",
        ...(user ? { closedByUserId: user.id } : undefined),
      });
      if (!closed) continue;
      closedItem = await getInboxItem(db, item.id);
      if (!closedItem) continue;
    }
    await deliverInboxItemChange(app, {
      change: {
        kind: "replied",
        who: user ? (user.displayName ?? user.email) : "A person",
      },
      delivery: args.delivery,
      exceptThreadId: args.threadId,
      item: closedItem,
      nowMs,
    });
  }
  /* oxlint-enable no-await-in-loop */
}
