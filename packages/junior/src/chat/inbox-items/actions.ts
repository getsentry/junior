import type { AppContext } from "@/app/context-types";
import type { User } from "@sentry/junior-plugin-api";
import { AutomationEditError } from "@/chat/automations/edit-rules";
import { ViewerTaskNotFoundError } from "@/chat/automations/read";
import { logWarn } from "@/chat/logging";
import { setTodoStatusByUser } from "@/chat/todos/store";
import {
  isEmptyUserInputAnswer,
  normalizeUserInputAnswer,
  type UserInputAnswer,
} from "@/chat/inbox-items/user-input-request";
import { deliverInboxItemChange, type InboxItemDelivery } from "./changes";
import type { InboxItemChange } from "./messages";
import {
  canActOnInboxItem,
  canAnswerInboxItem,
  canUserReadInboxItem,
  isAutomationAlertItem,
  isInboxItemForEveryone,
  isOnlyAssignee,
  isPluginInboxItem,
} from "./access";
import { subjectKindActions, subjectTodo } from "./subjects";
import { answerAutomationAlert } from "./automation-answer";
import { legacyChoiceAction } from "./plugin";
import { runPluginInboxItemAction } from "./plugin-action";
import {
  hasAssigneeRoles,
  dismissPluginInboxItem,
  leavePluginInboxItem,
  takeOverPluginClose,
} from "./plugin-dismiss";
import { matchReplyToInboxItems } from "./reply-match";
import { closeHandledReplyNotices } from "./reply-notice";
import {
  closeInboxItem,
  getInboxItem,
  listReplyActionItems,
  INBOX_ITEM_REPLIED_REASON,
  takeInboxItem,
  type InboxItem,
} from "./store";
import { inboxItemQuestion } from "@/chat/inbox-items/request";

/**
 * What a person can do with an Inbox item. A To-do's item takes only
 * `done` and `dismiss`. `done` on another item runs an action of its
 * subject kind, such as Resume (`PluginInboxSubjectKind.actions`).
 */
export type InboxItemAction = "take" | "submit" | "dismiss" | "done";

/** An expected failure of a person action, for the API to report. */
export class InboxItemActionError extends Error {
  readonly code: "conflict" | "forbidden" | "invalid" | "not_found";

  constructor(code: InboxItemActionError["code"], message: string) {
    super(message);
    this.name = "InboxItemActionError";
    this.code = code;
  }
}

/** Read one Inbox item that a User can see, or fail as not found. */
export async function readInboxItemForUser(
  app: Pick<AppContext, "plugins" | "sql">,
  user: User,
  id: string,
): Promise<InboxItem> {
  const item = await getInboxItem(app.sql.db(), id);
  if (!item || !(await canUserReadInboxItem(app, item, user))) {
    throw new InboxItemActionError("not_found", "Inbox item not found.");
  }
  return item;
}

function closedStatus(action: Exclude<InboxItemAction, "take">) {
  return action === "dismiss" ? "dismissed" : "done";
}

/** The change that one person action makes, for messages and notes. */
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

/**
 * Return whether a closed item is the result of this same action. An item
 * that a person's message closed never matches a card or Inbox action.
 */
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

/**
 * Do one person action on an Inbox item and tell its linked Conversations. A
 * retry of the same close resends missing messages and succeeds. With
 * `firstCloseOnly`, only the closing call succeeds, so a card click adds one
 * Turn. `exceptConversationId`, where the person acted, gets no message.
 */
export async function actOnInboxItem(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    action: InboxItemAction;
    answer?: UserInputAnswer;
    delivery: InboxItemDelivery;
    exceptConversationId?: string;
    firstCloseOnly?: boolean;
    id: string;
    /** With `done`, the id of the subject kind's action to run. */
    kindAction?: string;
    nowMs?: number;
    user: User;
  },
): Promise<InboxItem> {
  const { action, user } = args;
  const nowMs = args.nowMs ?? Date.now();
  const db = app.sql.db();
  const item = await readInboxItemForUser(app, user, args.id);
  const todo = subjectTodo(item.subject);
  if (todo) {
    if (action !== "done" && action !== "dismiss") {
      throw new InboxItemActionError(
        "invalid",
        "A To-do item takes only Done or Dismiss.",
      );
    }
    const closed = await closeTodoItem(app, item, user, nowMs, action);
    await closeHandledReplyNotices(db, {
      item: closed,
      nowMs,
      userId: user.id,
    });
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
    // The roles on the object are the assignees, and a take cannot change
    // them on the provider.
    if (hasAssigneeRoles(app, item)) {
      throw new InboxItemActionError(
        "invalid",
        "Roles on the object set who is on this item.",
      );
    }
    // A retry after a failed send finds the User already the only assignee.
    // It still sends: each take message has a key, so only missing ones go.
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
      exceptConversationId: args.exceptConversationId,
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
    if (left === "closed") {
      // The dismiss took over the close that its removal caused.
      closedNow = true;
      closed = await readInboxItemForUser(app, user, item.id);
    } else if (left !== "close") {
      await deliverInboxItemChange(app, {
        delivery: args.delivery,
        item: left,
        nowMs,
      });
      return left;
    }
  }

  if (!closedNow && item.status === "open") {
    if (!canAnswerInboxItem(item, user.id)) {
      throw new InboxItemActionError(
        "forbidden",
        "Only an assignee can act on this item.",
      );
    }
    const answer =
      action === "submit" ? submittedAnswer(item, args.answer) : undefined;
    closedNow = await closeInboxItem(db, {
      closedByUserId: user.id,
      id: item.id,
      nowMs,
      status: closedStatus(action),
      ...(answer ? { answer } : undefined),
      ...(kindAction ? { action: kindAction } : undefined),
    });
    closed = await readInboxItemForUser(app, user, item.id);
  }
  if (
    args.firstCloseOnly
      ? !closedNow
      : !isSameClose(closed, action, user, kindAction)
  ) {
    throw new InboxItemActionError("conflict", "Inbox item is closed.");
  }
  await closeHandledReplyNotices(db, {
    item: closed,
    nowMs,
    userId: user.id,
  });
  // The plugin that added the item does the work of its kind action, so
  // the action starts no Turn. A retry of the same action calls the plugin
  // again. An item that a plugin added with choices, before kinds had
  // actions, runs the action that its picked label names.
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
  // Core takes the step that a person picked on an Automation alert. A
  // retry of the same answer takes it again.
  if (action === "submit" && isAutomationAlertItem(closed)) {
    try {
      await answerAutomationAlert(app, { item: closed, user });
    } catch (error) {
      if (error instanceof ViewerTaskNotFoundError) {
        throw new InboxItemActionError("not_found", "Automation not found.");
      }
      if (error instanceof AutomationEditError) {
        throw new InboxItemActionError("invalid", error.message);
      }
      throw error;
    }
  }
  await deliverInboxItemChange(app, {
    change: reviewItemChange(action, user),
    delivery: args.delivery,
    exceptConversationId: args.exceptConversationId,
    item: closed,
    nowMs,
  });
  return closed;
}

/**
 * Dismiss an `assigneeRoles` item for one assignee: the plugin removes them
 * on its provider first, and a refusal fails the dismiss. Return the item
 * when others stay, `close` when they were the only one, and `closed` when
 * the provider's webhook closed it first and this dismiss took that over.
 */
async function leavePluginItemOnDismiss(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  item: InboxItem,
  user: User,
  nowMs: number,
): Promise<InboxItem | "close" | "closed"> {
  if (!canActOnInboxItem(item, user.id)) {
    throw new InboxItemActionError(
      "forbidden",
      "Only an assignee can act on this item.",
    );
  }
  try {
    await dismissPluginInboxItem(app, { item, nowMs, user });
  } catch (error) {
    logWarn("inbox_item.plugin_dismiss.failed", {
      "app.inbox_item.id": item.id,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    throw new InboxItemActionError(
      "conflict",
      "The provider did not remove you, so you stay on this item. Try again.",
    );
  }
  const outcome = await leavePluginInboxItem(app, {
    item,
    nowMs,
    userId: user.id,
  });
  if (outcome === "closed") {
    // The provider's webhook for this removal can close the item first,
    // when it left nobody on it. That close is this dismiss.
    const taken = await takeOverPluginClose(app, {
      item,
      nowMs: Date.now(),
      sinceMs: nowMs,
      userId: user.id,
    });
    if (taken) return "closed";
    throw new InboxItemActionError("conflict", "Inbox item is closed.");
  }
  if (outcome === "last") return "close";
  // Their role may have been their only way to see the item, and they just
  // left it, so this read does not check their access again.
  const left = await getInboxItem(app.sql.db(), item.id);
  if (!left) {
    throw new InboxItemActionError("not_found", "Inbox item not found.");
  }
  return left;
}

/**
 * Close a To-do item for its assignee through its To-do: Done marks the
 * To-do done, and Dismiss drops it. The To-do change closes the item as
 * done or dismissed (`syncTodoInboxItems`), and the agent sees it in its
 * next To-do delta, so it sends no message and starts no Turn. A retry
 * after the item closed the same way by the same person succeeds.
 */
async function closeTodoItem(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,
  item: InboxItem,
  user: User,
  nowMs: number,
  action: "dismiss" | "done",
): Promise<InboxItem> {
  const todo = subjectTodo(item.subject)!;
  if (item.status === "open") {
    if (!canActOnInboxItem(item, user.id)) {
      throw new InboxItemActionError(
        "forbidden",
        "Only an assignee can act on this item.",
      );
    }
    await setTodoStatusByUser(app, app.sql, {
      assignedOnly: true,
      conversationId: todo.conversationId,
      id: todo.id,
      nowMs,
      status: action === "done" ? "done" : "dropped",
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

/**
 * Return whether a reply from this User answers an open action item, or is
 * a retry of the reply from this User that closed it.
 */
function replyAnswers(item: InboxItem, user: User | undefined): boolean {
  if (item.status !== "open") return item.closedBy?.userId === user?.id;
  if (isInboxItemForEveryone(item)) return false;
  return (
    user !== undefined &&
    item.assignees.some((assignee) => assignee.userId === user.id)
  );
}

/**
 * Return whether the User is assigned an open question that the agent asked
 * in this Conversation.
 */
export async function hasOpenQuestionForUser(
  app: Pick<AppContext, "sql">,
  args: {
    conversationId: string;
    resolveUser: () => Promise<User | undefined>;
  },
): Promise<boolean> {
  const items = (
    await listReplyActionItems(app.sql.db(), args.conversationId)
  ).filter((item) => item.status === "open");
  if (items.length === 0) return false;
  const user = await args.resolveUser();
  return items.some((item) => replyAnswers(item, user));
}

/** Return the answer that the text of a person's message gives to an item. */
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

/**
 * Close the open action items that a person's thread reply answered, saving
 * `text` as each answer, after the reply is saved so it reaches the agent. An
 * item closes only if the agent added it here, the replier is an assigned User,
 * and the decision model matches it. A failed decision closes none, and a click
 * that closes first wins. Only other linked Conversations get a keyed message.
 */
export async function closeInboxItemsAnsweredByReply(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    /**
     * Return false when the replier may not answer, such as a Slack author
     * outside the allowed domains. It runs only when an item can match.
     */
    canAnswer?: () => Promise<boolean>;
    conversationId: string;
    delivery: InboxItemDelivery;
    nowMs?: number;
    resolveUser: () => Promise<User | undefined>;
    text: string;
  },
): Promise<void> {
  const db = app.sql.db();
  const items = await listReplyActionItems(db, args.conversationId);
  if (items.length === 0) return;
  if (args.canAnswer && !(await args.canAnswer())) return;
  const user = await args.resolveUser();
  const nowMs = args.nowMs ?? Date.now();
  const answered = items.filter((candidate) => replyAnswers(candidate, user));
  let matched: Set<string>;
  try {
    matched = await matchReplyToInboxItems(app, {
      conversationId: args.conversationId,
      items: answered.filter((candidate) => candidate.status === "open"),
      text: args.text,
    });
  } catch (error) {
    // The reply is already saved, so the agent still gets it.
    logWarn("inbox_item.reply_match.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
      "gen_ai.conversation.id": args.conversationId,
    });
    matched = new Set();
  }
  // A retry of a reply still delivers the items that it closed.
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
      exceptConversationId: args.conversationId,
      item: closedItem,
      nowMs,
    });
  }
  /* oxlint-enable no-await-in-loop */
}
