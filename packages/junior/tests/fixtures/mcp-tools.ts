import { type AppContext } from "@/app/context";
import type { ThreadMessageMeta } from "@/threads/message-meta";
import { recordAttachmentsDelivered } from "@/threads/projection";
import { createSqlStore } from "@/threads/sql/store";
import { historyItemFromPiMessage } from "@/core/history/items";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { insertInboxItem, type InboxItem } from "@/inbox-items/store";
import { saveScheduledAutomation } from "@/automations/schedules/tasks";
import { juniorThreadParticipants } from "@/db/schema";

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

export async function seedMcpThread(
  app: AppContext,
  args: {
    threadId: string;
    email: string;
    title: string;
    visibility?: "private" | "public";
  },
): Promise<void> {
  const sql = app.sql;
  await createSqlStore(sql, app.state).recordActivity({
    threadId: args.threadId,
    destination: DESTINATION,
    nowMs: Date.now(),
    title: args.title,
    visibility: args.visibility ?? "public",
  });
  const viewer = await requireViewer(app, args.email);
  await sql.db().insert(juniorThreadParticipants).values({
    lastMessageAt: new Date(),
    rootThreadId: args.threadId,
    userId: viewer.id,
  });
}

export async function appendMcpMessages(
  app: AppContext,
  threadId: string,
  messages: readonly {
    messageId?: string;
    role: "assistant" | "user";
    text: string;
    meta?: ThreadMessageMeta;
  }[],
): Promise<void> {
  const nowMs = Date.now();
  await app.stores.events.append(
    threadId,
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

export async function deliverMcpFile(
  app: AppContext,
  threadId: string,
  filename: string,
): Promise<void> {
  await recordAttachmentsDelivered(app, {
    attachments: [
      { bytes: 42, contentType: "text/x-diff", filename, id: `id-${filename}` },
    ],
    threadId,
    toolCallId: `send-${filename}`,
  });
}

export async function appendMcpReasoning(
  app: AppContext,
  threadId: string,
  reasoning: string,
): Promise<void> {
  const nowMs = Date.now();
  await app.stores.events.append(threadId, [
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

export async function seedMcpInboxItem(
  app: AppContext,
  args: {
    assignedToEveryone?: boolean;
    createdAtMs?: number;
    threadId: string;
    email: string;
    kind?: "action" | "notice";
    namesViewer?: boolean;
    title: string;
  },
): Promise<InboxItem> {
  const viewer = await requireViewer(app, args.email);
  const item = await insertInboxItem(app, app.sql.db(), {
    owner: { id: args.threadId, kind: "conversation" },
    assignedToEveryone: args.assignedToEveryone ?? false,
    assigneeUserIds: args.namesViewer === false ? [] : [viewer.id],
    body: "Pick one.",
    threadIds: [args.threadId],
    nowMs: args.createdAtMs ?? Date.now(),
    ...(args.kind === "notice"
      ? { kind: "notice", subject: { id: args.threadId, kind: "reply" } }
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
    threadId: `slack:${DESTINATION.channelId}:${args.slackUserId}:link`,
    destination: DESTINATION,
    visibility: "public",
  });
}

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
    threadId: `slack:${destination.channelId}:${args.id}`,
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
