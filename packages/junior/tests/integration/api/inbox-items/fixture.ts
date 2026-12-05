import { randomUUID } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import type { AppContext } from "@/app/context";
import { createInboxItemRoutes } from "@/api/inbox-items/routes";
import type { ShowInboxItem } from "@/chat/inbox-items/changes";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { insertInboxItem } from "@/chat/inbox-items/store";
import type { UserInputRequest } from "@/chat/inbox-items/user-input-request";
import { getConversation } from "@/chat/task-execution/store";
import type { ConversationFixture } from "../../../fixtures/conversation";
import { user } from "../../../fixtures/slack-viewer";

/** A question with a choice and a text field. */
export const REQUEST: UserInputRequest = {
  question: "Approve or reject this entry?",
  fields: [
    {
      id: "decision",
      kind: "choice",
      label: "Decision",
      options: [{ label: "Approve" }, { label: "Reject" }],
    },
    { id: "reason", kind: "text", label: "Reason" },
  ],
};

/** Record a public Slack Conversation in `CPUB`. */
export async function slackConversation(
  appContext: AppContext,
  conversationId: string,
): Promise<void> {
  await appContext.stores.conversations.recordActivity({
    conversationId,
    destination: { platform: "slack", teamId: "T123", channelId: "CPUB" },
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
    source: "slack",
    visibility: "public",
  });
}

// Store an item of a Conversation's agent, as these API cases read it: a
// question with any stored request, or a notice from before
// `askUserQuestion`. The tool cases are in `inbox-item-tools.test.ts`.
export async function addItem(
  appContext: AppContext,
  input: {
    assignees: string[];
    body: string;
    conversation_ids?: string[];
    kind: "action" | "notice";
    request?: UserInputRequest;
    title: string;
  },
): Promise<string> {
  const owner = "slack:CPUB:1.000001";
  const everyone = input.assignees.includes("everyone");
  const assigneeUserIds = await Promise.all(
    input.assignees
      .filter((assignee) => assignee !== "everyone")
      .map(async (email) => (await user(appContext, email)).id),
  );
  const item = await insertInboxItem(appContext, appContext.sql.db(), {
    assignedToEveryone: everyone,
    assigneeUserIds,
    body: input.body,
    conversationIds: [owner, ...(input.conversation_ids ?? [])],
    kind: input.kind,
    nowMs: Date.now(),
    owner: { id: owner, kind: "conversation" },
    ...(input.request ? { request: input.request } : undefined),
    subject: { id: `ask:${randomUUID()}`, kind: "question" },
    title: input.title,
  });
  return item!.id;
}

/** Call the Inbox item API as `viewer`. */
export function inboxItemsApi(
  appContext: AppContext,
  fixture: ConversationFixture,
  viewer: User,
  options: { show?: ShowInboxItem } = {},
) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  if (options.show) {
    // The Inbox routes alone, with the caller's show of each changed item.
    app.route(
      "/api/inbox-items",
      createInboxItemRoutes({
        app: appContext,
        delivery: { queue: fixture.queue, show: options.show },
      }),
    );
  } else {
    app.route(
      "/",
      createJuniorApi({
        app: appContext,
        conversationWorkQueue: fixture.queue,
      }),
    );
  }
  return {
    act: (id: string, body: unknown) =>
      app.request(`http://localhost/api/inbox-items/${id}/actions`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    get: (path: string) =>
      app.request(`http://localhost/api/inbox-items${path}`),
  };
}

/** Read the messages that wait for a Conversation's next Turn. */
export async function pendingMessages(
  appContext: AppContext,
  conversationId: string,
) {
  const conversation = await getConversation({
    state: appContext.state,
    conversationId,
  });
  return conversation?.execution.pendingMessages ?? [];
}

/** Read the saved messages that record an item change of `kind`. */
export async function savedChanges(
  appContext: AppContext,
  conversationId: string,
  kind: "taken" | "dismissed",
) {
  const messages = projectConversationMessages(
    await appContext.stores.events.loadMessageHistory(conversationId),
  );
  return messages.filter((message) =>
    message.meta?.reviewItemChanges?.some((change) => change.kind === kind),
  );
}
