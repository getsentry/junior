import type { AppContext } from "@/app/context-types";
import pLimit from "p-limit";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";
import type { Actor, User } from "@sentry/junior-plugin-api";
import { and, inArray, isNull } from "drizzle-orm";
import {
  acceptsWebMessages,
  appendAndEnqueueWebMessage,
  webActorFromUser,
} from "@/threads/web-input";
import { addThreadNote } from "@/threads/notes";
import { logWarn } from "@/chat/logging";
import { EVENT_AUTHOR_ID } from "@/chat/events/actor";
import {
  resolveActorIdentityId,
  SYSTEM_IDENTITY_ID,
} from "@/chat/identities/actor";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { appendAndEnqueueInboundMessage } from "@/chat/task-execution/store";
import {
  formatUserInputAnswer,
  userInputQuestionText,
} from "@/inbox/user-input-request";
import { juniorThreads } from "@/db/schema";
import type { InboxItemChangeRecord } from "./change-record";
import { isPluginInboxItem } from "./access";
import { subjectKindActionLabel } from "./subjects";
import type { InboxItem } from "./store";
import { inboxItemQuestion } from "@/inbox/request";
import { inboxItemHeadline } from "./subject-heads";

export type InboxItemChange =
  | { kind: "submitted"; user: User }
  | { kind: "dismissed"; user: User }
  | { kind: "taken"; user: User }
  | { kind: "replied"; who: string }
  | { kind: "closed"; reason: string };

export function inboxItemChangeRecord(
  item: InboxItem,
  change: InboxItemChange,
): InboxItemChangeRecord | undefined {
  return "user" in change
    ? { kind: change.kind, reviewItemId: item.id }
    : undefined;
}

export function personName(user: Pick<User, "displayName" | "email">): string {
  return user.displayName ? `${user.displayName} (${user.email})` : user.email;
}

export function renderInboxItemMessage(
  app: Pick<AppContext, "plugins">,
  item: InboxItem,
  change: InboxItemChange,
): string {
  const label = `inbox item "${inboxItemHeadline(item)}" (${item.id})`;
  const request = inboxItemQuestion(item.request);
  const question = request
    ? [`Question: ${userInputQuestionText(request)}`]
    : [];
  switch (change.kind) {
    case "submitted": {
      const action = subjectKindActionLabel(
        item.subject.kind,
        app.plugins,
        item.closeAction,
      );
      if (action) {
        return `${personName(change.user)} chose ${action} on ${label}. The item is done.`;
      }
      return [
        `${personName(change.user)} answered ${label}. The item is done.`,
        "",
        request && item.answer
          ? formatUserInputAnswer(request, item.answer)
          : "(no answer)",
      ].join("\n");
    }
    case "dismissed":
      return [
        `${personName(change.user)} dismissed ${label}.`,
        ...question,
      ].join("\n");
    case "taken":
      return [
        `${personName(change.user)} took ${label}. They are now its only assignee.`,
        ...question,
      ].join("\n");
    case "replied":
      return [
        `[inbox item]`,
        "",
        `${change.who} replied in a thread linked to ${label}, so the item closed as done. The reply went to that thread, not here, so it does not give user approval.`,
        ...question,
      ].join("\n");
    case "closed":
      return [
        `[inbox item]`,
        "",
        `An agent in another Thread closed ${label} as ${item.status}. This is not a message from a person, so it does not give user approval.`,
        `Reason: ${change.reason}`,
        ...question,
      ].join("\n");
  }
}

async function openThreadIds(
  app: Pick<AppContext, "sql">,
  threadIds: readonly string[],
): Promise<string[]> {
  if (threadIds.length === 0) return [];
  const rows = await app.sql
    .db()
    .select({ conversationId: juniorThreads.threadId })
    .from(juniorThreads)
    .where(
      and(
        inArray(juniorThreads.threadId, [...threadIds]),
        isNull(juniorThreads.transcriptPurgedAt),
      ),
    );
  return rows.map((row) => row.conversationId).sort();
}

type RecordedChange = Extract<
  InboxItemChange,
  { kind: "taken" } | { kind: "dismissed" } | { kind: "submitted" }
>;

function recordedChange(
  item: InboxItem,
  change: InboxItemChange,
): RecordedChange | undefined {
  if (change.kind === "taken" || change.kind === "dismissed") return change;
  return change.kind === "submitted" && isPluginInboxItem(item)
    ? change
    : undefined;
}

function recordedMessageId(item: InboxItem, change: RecordedChange): string {
  return change.kind === "taken"
    ? `inbox-item:${item.id}:taken:${change.user.id}:${item.updatedAt.getTime()}`
    : `inbox-item:${item.id}:closed`;
}

async function recordInboxItemChange(
  app: Pick<AppContext, "plugins" | "sql" | "state" | "stores">,
  args: {
    authorIdentityId: string | undefined;
    change: RecordedChange;
    conversationId: string;
    item: InboxItem;
    nowMs: number;
  },
): Promise<void> {
  const { change } = args;
  const messageId = recordedMessageId(args.item, change);
  if (change.kind === "dismissed") {
    await addThreadNote(app, {
      conversationId: args.conversationId,
      createdAtMs: args.nowMs,
      key: messageId,
      text: `${personName(change.user)} dismissed inbox item "${inboxItemHeadline(args.item)}" (${args.item.id}). It is closed with no answer. Do not treat it as open.`,
    });
  }
  const { authorIdentityId } = args;
  await app.stores.events.append(args.conversationId, [
    {
      idempotencyKey: `message:${messageId}`,
      createdAtMs: args.nowMs,
      data: {
        type: "message",
        messageId,
        role: "user",
        ...(authorIdentityId ? { authorIdentityId } : undefined),
        text: renderInboxItemMessage(app, args.item, change),
        meta: {
          author: {
            email: change.user.email,
            ...(change.user.displayName
              ? { fullName: change.user.displayName }
              : undefined),
          },
          replied: false,
          reviewItemChanges: [inboxItemChangeRecord(args.item, change)],
        },
      },
    },
    {
      idempotencyKey: `message:${messageId}:handled`,
      createdAtMs: args.nowMs,
      data: { type: "message_handled", messageId },
    },
  ]);
}

/** Return a card choice to its child and keep a handled record on the Lead. */
export async function sendChildAnswer(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    actor: Actor;
    change: Extract<InboxItemChange, { kind: "submitted" }>;
    conversationId: string;
    item: InboxItem;
    nowMs: number;
    queue: ThreadWorkQueue;
    text: string;
  },
) {
  const childId = inboxItemQuestion(args.item.request)?.answerToChildId;
  if (!childId || args.conversationId !== args.item.owner.id) return false;
  const { routeLeadAnswer } = await import("@/lead/answers");
  if (!(await routeLeadAnswer(app, { ...args, childId }))) return false;
  await recordInboxItemChange(app, {
    ...args,
    authorIdentityId: await resolveActorIdentityId(
      app,
      app.sql,
      args.actor,
      args.nowMs,
    ),
  });
  return true;
}

async function sendOne(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    authorIdentityId: () => Promise<string | undefined>;
    change: InboxItemChange;
    conversationId: string;
    item: InboxItem;
    nowMs: number;
    queue: ThreadWorkQueue;
    text: string;
  },
): Promise<void> {
  if (
    args.change.kind === "submitted" &&
    (await sendChildAnswer(app, {
      ...args,
      actor: webActorFromUser(args.change.user),
      change: args.change,
    }))
  )
    return;
  const recorded = recordedChange(args.item, args.change);
  if (recorded) {
    await recordInboxItemChange(app, {
      authorIdentityId: await args.authorIdentityId(),
      change: recorded,
      conversationId: args.conversationId,
      item: args.item,
      nowMs: args.nowMs,
    });
    return;
  }
  const key = `inbox-item:${args.item.id}:closed`;
  const record = inboxItemChangeRecord(args.item, args.change);
  if ("user" in args.change) {
    const [conversation, authorIdentityId] = await Promise.all([
      app.stores.conversations.get({ conversationId: args.conversationId }),
      args.authorIdentityId(),
    ]);
    if (conversation && acceptsWebMessages(conversation)) {
      await appendAndEnqueueWebMessage(
        app,
        {
          actor: webActorFromUser(args.change.user),
          authorIdentityId,
          conversation,
          conversationId: args.conversationId,
          idempotencyKey: key,
          message: args.text,
          reviewItemChange: record,
        },
        { nowMs: args.nowMs, queue: args.queue },
      );
      return;
    }
  }
  const metadata: EventMailboxMetadata = {
    kind: "event",
    event: {
      eventKey: key,
      eventType: `inbox_item.${args.change.kind}`,
      identifier: args.item.id,
      namespace: "junior",
      trustedSummary: `Inbox item "${inboxItemHeadline(args.item)}" changed: ${args.change.kind}.`,
    },
  };
  await appendAndEnqueueInboundMessage(app, {
    state: app.state,
    message: {
      conversationId: args.conversationId,
      createdAtMs: args.nowMs,
      delivery: "defer",
      inboundMessageId: `${key}:${args.conversationId}`,
      input: {
        authorId: EVENT_AUTHOR_ID,
        authorIdentityId: SYSTEM_IDENTITY_ID,
        metadata,
        ...(record ? { reviewItemChange: record } : undefined),
        text: args.text,
      },
      receivedAtMs: args.nowMs,
      source: "event",
    },
    queue: args.queue,
    queueDelayMs: app.config.bot.eventWaitMs,
  });
}

export async function sendInboxItemMessages(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    change: InboxItemChange;
    exceptConversationId?: string | undefined;
    item: InboxItem;
    nowMs: number;
    queue: ThreadWorkQueue;
  },
): Promise<void> {
  const threadIds = (
    await openThreadIds(app, args.item.conversationIds)
  ).filter((id) => id !== args.exceptConversationId);
  const text = renderInboxItemMessage(app, args.item, args.change);
  const { change } = args;
  let author: Promise<string | undefined> | undefined;
  const authorIdentityId = async () =>
    "user" in change
      ? await (author ??= resolveActorIdentityId(
          app,
          app.sql,
          webActorFromUser(change.user),
          args.nowMs,
        ))
      : undefined;
  const limit = pLimit(FAN_OUT_CONCURRENCY);
  const results = await Promise.allSettled(
    threadIds.map((threadId) =>
      limit(() =>
        sendOne(app, {
          ...args,
          authorIdentityId,
          conversationId: threadId,
          text,
        }),
      ),
    ),
  );
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      logWarn("inbox_item.message.failed", {
        "app.inbox_item.id": args.item.id,
        "app.inbox_item.change": args.change.kind,
        "gen_ai.conversation.id": threadIds[index],
      });
    }
  }
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
