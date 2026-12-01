import { getConversationEventStore, getDb, getSqlExecutor } from "@/chat/db";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/chat/pi/messages";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { insertInboxItem, type InboxItem } from "@/chat/inbox-items/store";
import { saveScheduledAutomation } from "@/chat/scheduled-automations/tasks";
import { juniorConversationParticipants } from "@/db/schema";

const DESTINATION = {
  channelId: "C123",
  platform: "slack" as const,
  teamId: "T123",
};

async function requireViewer(email: string) {
  const viewer = await resolveViewerUser(email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  return viewer;
}

/** Store one root Conversation that the named viewer takes part in. */
export async function seedMcpConversation(args: {
  conversationId: string;
  email: string;
  title: string;
  /** Public by default. */
  visibility?: "private" | "public";
}): Promise<void> {
  const sql = getSqlExecutor();
  await createSqlStore(sql).recordActivity({
    conversationId: args.conversationId,
    destination: DESTINATION,
    nowMs: Date.now(),
    title: args.title,
    visibility: args.visibility ?? "public",
  });
  const viewer = await requireViewer(args.email);
  await sql.db().insert(juniorConversationParticipants).values({
    lastMessageAt: new Date(),
    rootConversationId: args.conversationId,
    userId: viewer.id,
  });
}

/** Append user and assistant messages to one Conversation, oldest first. */
export async function appendMcpMessages(
  conversationId: string,
  messages: readonly {
    messageId?: string;
    role: "assistant" | "user";
    text: string;
  }[],
): Promise<void> {
  const nowMs = Date.now();
  await getConversationEventStore().append(
    conversationId,
    messages.map(({ messageId, role, text }, index) => ({
      data: {
        type: "message" as const,
        messageId: messageId ?? `message-${index}`,
        role,
        text,
      },
      createdAtMs: nowMs + index,
    })),
  );
}

/**
 * Append one assistant step to one Conversation: reasoning and a tool call,
 * then the tool result.
 */
export async function appendMcpToolStep(
  conversationId: string,
  step: { reasoning: string; toolCallId: string; toolName: string },
): Promise<void> {
  const nowMs = Date.now();
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const messages: PiMessage[] = [
    {
      role: "assistant",
      api: "anthropic-messages",
      provider: "vercel-ai-gateway",
      model: "test-model",
      usage,
      stopReason: "toolUse",
      content: [
        { type: "thinking", thinking: step.reasoning },
        {
          type: "toolCall",
          id: step.toolCallId,
          name: step.toolName,
          arguments: { query: "private input" },
        },
      ],
      timestamp: nowMs,
    },
    {
      role: "toolResult",
      toolCallId: step.toolCallId,
      toolName: step.toolName,
      content: [{ type: "text", text: "private output" }],
      isError: false,
      timestamp: nowMs + 1,
    },
  ];
  await getConversationEventStore().append(
    conversationId,
    messages.map((message, index) => ({
      data: historyItemFromPiMessage(message, { authority: "context" }),
      createdAtMs: nowMs + index,
    })),
  );
}

/** Store one open private action Inbox item assigned to the named viewer. */
export async function seedMcpInboxItem(args: {
  conversationId: string;
  email: string;
  title: string;
}): Promise<InboxItem> {
  const viewer = await requireViewer(args.email);
  const item = await insertInboxItem(getDb(), {
    subject: { id: args.title, kind: "question" },
    owner: { id: args.conversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: [viewer.id],
    body: "Pick one.",
    conversationIds: [args.conversationId],
    kind: "action",
    nowMs: Date.now(),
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
    title: args.title,
  });
  if (!item) throw new Error(`Inbox item ${args.title} was not stored`);
  return item;
}

/**
 * Store one daily scheduled Automation that the named viewer created. Its
 * creator gets a Slack identity in `T123` with the given Slack user ID. A
 * private Automation posts to a private channel, which hides it from people
 * who did not create it.
 */
export async function seedMcpAutomation(args: {
  email: string;
  id: string;
  instruction: string;
  slackUserId: string;
  title: string;
  visibility: "private" | "public";
}): Promise<void> {
  const destination = {
    ...DESTINATION,
    channelId: args.visibility === "public" ? "C123" : "CPRIVATE",
  };
  await createSqlStore(getSqlExecutor()).recordActivity({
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
  const creator = await requireViewer(args.email);
  const identity = creator.identities.find(
    (candidate) => candidate.provider === "slack",
  );
  if (!identity) throw new Error(`missing Slack identity for ${args.email}`);
  const nowMs = Date.now();
  await saveScheduledAutomation(getDb(), {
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
