import { type AppContext } from "@/app/context";
import type { ConversationMessageMeta } from "@/chat/state/conversation";
import { createSqlStore } from "@/conversations/sql/store";
import { historyItemFromPiMessage } from "@/core/history/items";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { insertInboxItem, type InboxItem } from "@/inbox/store";
import { saveScheduledAutomation } from "@/automations/schedules/tasks";
import { juniorConversationParticipants } from "@/db/schema";

const DESTINATION = {
  channelId: "C123",
  platform: "slack" as const,
  teamId: "T123",
};

async function requireViewer(app: AppContext, email: string) {
  const viewer = await resolveViewerUser(app, email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  return viewer;
}

/** Store one root Conversation that the named viewer takes part in. */
export async function seedMcpConversation(
  app: AppContext,
  args: {
    conversationId: string;
    email: string;
    title: string;
    /** Public by default. */
    visibility?: "private" | "public";
  },
): Promise<void> {
  const sql = app.sql;
  await createSqlStore(sql, app.state).recordActivity({
    conversationId: args.conversationId,
    destination: DESTINATION,
    nowMs: Date.now(),
    title: args.title,
    visibility: args.visibility ?? "public",
  });
  const viewer = await requireViewer(app, args.email);
  await sql.db().insert(juniorConversationParticipants).values({
    lastMessageAt: new Date(),
    rootConversationId: args.conversationId,
    userId: viewer.id,
  });
}

/** Append user and assistant messages to one Conversation, oldest first. */
export async function appendMcpMessages(
  app: AppContext,
  conversationId: string,
  messages: readonly {
    messageId?: string;
    role: "assistant" | "user";
    text: string;
    meta?: ConversationMessageMeta;
  }[],
): Promise<void> {
  const nowMs = Date.now();
  await app.stores.events.append(
    conversationId,
    messages.map(({ messageId, role, text, meta }, index) => ({
      data: {
        type: "message" as const,
        messageId: messageId ?? `message-${index}`,
        role,
        text,
        ...(meta ? { meta: { ...meta } } : undefined),
      },
      createdAtMs: nowMs + index,
    })),
  );
}

/** Append one model step that holds only reasoning to one Conversation. */
export async function appendMcpReasoning(
  app: AppContext,
  conversationId: string,
  reasoning: string,
): Promise<void> {
  const nowMs = Date.now();
  await app.stores.events.append(conversationId, [
    {
      data: historyItemFromPiMessage(
        {
          role: "assistant",
          api: "anthropic-messages",
          provider: "vercel-ai-gateway",
          model: "test-model",
          stopReason: "toolUse",
          content: [{ type: "thinking", thinking: reasoning }],
          timestamp: nowMs,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
        },
        { authority: "context" },
      ),
      createdAtMs: nowMs,
    },
  ]);
}

/** Store one open Inbox item assigned to the named viewer. */
export async function seedMcpInboxItem(
  app: AppContext,
  args: {
    /** Also assign it to Everyone. The viewer stays a named assignee. */
    assignedToEveryone?: boolean;
    conversationId: string;
    email: string;
    /** A notice is a reply notice, with no question. Defaults to an action. */
    kind?: "action" | "notice";
    /** False assigns it to no one by name. Defaults to the viewer. */
    namesViewer?: boolean;
    title: string;
  },
): Promise<InboxItem> {
  const viewer = await requireViewer(app, args.email);
  const item = await insertInboxItem(app, app.sql.db(), {
    owner: { id: args.conversationId, kind: "conversation" },
    assignedToEveryone: args.assignedToEveryone ?? false,
    assigneeUserIds: args.namesViewer === false ? [] : [viewer.id],
    body: "Pick one.",
    conversationIds: [args.conversationId],
    nowMs: Date.now(),
    ...(args.kind === "notice"
      ? { kind: "notice", subject: { id: args.conversationId, kind: "reply" } }
      : {
          kind: "action",
          subject: { id: args.title, kind: "question" },
          request: {
            question: "Ship it?",
            fields: [
              {
                id: "decision",
                kind: "choice",
                label: "Decision",
                options: [{ label: "Ship" }, { label: "Wait" }],
              },
            ],
          },
        }),
    title: args.title,
  });
  if (!item) throw new Error(`Inbox item ${args.title} was not stored`);
  return item;
}

/** Link a Slack identity in `T123` to the named viewer. */
export async function linkMcpSlackIdentity(
  app: AppContext,
  args: { email: string; slackUserId: string },
): Promise<void> {
  await createSqlStore(app.sql, app.state).recordActivity({
    actor: {
      email: args.email,
      platform: "slack",
      slackUserId: args.slackUserId,
      teamId: DESTINATION.teamId,
    },
    conversationId: `slack:${DESTINATION.channelId}:${args.slackUserId}:link`,
    destination: DESTINATION,
    visibility: "public",
  });
}

/**
 * Store one daily scheduled Automation that the named viewer created. Its
 * creator gets a Slack identity in `T123` with the given Slack user ID. A
 * private Automation posts to a private channel, which hides it from people
 * who did not create it.
 */
export async function seedMcpAutomation(
  app: AppContext,
  args: {
    email: string;
    id: string;
    instruction: string;
    slackUserId: string;
    title: string;
    visibility: "private" | "public";
  },
): Promise<void> {
  const destination = {
    ...DESTINATION,
    channelId: args.visibility === "public" ? "C123" : "CPRIVATE",
  };
  await createSqlStore(app.sql, app.state).recordActivity({
    actor: {
      email: args.email,
      platform: "slack",
      slackUserId: args.slackUserId,
      teamId: destination.teamId,
    },
    conversationId: `slack:${destination.channelId}:${args.id}`,
    destination,
    visibility: args.visibility,
  });
  const creator = await requireViewer(app, args.email);
  const identity = creator.identities.find(
    (candidate) => candidate.provider === "slack",
  );
  if (!identity) throw new Error(`missing Slack identity for ${args.email}`);
  const nowMs = Date.now();
  await saveScheduledAutomation(app, app.sql.db(), {
    id: args.id,
    conversationAccess: { audience: "channel", visibility: args.visibility },
    createdAtMs: nowMs,
    createdBy: { slackUserId: args.slackUserId },
    creatorIdentityId: identity.id,
    credentialMode: "creator",
    destination,
    nextRunAtMs: nowMs + 60_000,
    outcomes: [],
    schedule: {
      description: "",
      kind: "recurring",
      recurrence: {
        frequency: "daily",
        interval: 1,
        startDate: new Date(nowMs).toISOString().slice(0, 10),
        time: { hour: 12, minute: 0 },
      },
      timezone: "UTC",
    },
    status: "active",
    task: { kind: "instruction", instruction: args.instruction },
    title: args.title,
    updatedAtMs: nowMs,
  });
}
