/** Own the MCP view of an Inbox item. */
import * as z from "zod";
import { getDashboardInboxItemLink } from "@/chat/dashboard-link";
import { type InboxItemPayload } from "@/inbox/schema";
import { inboxItemQuestion } from "@/inbox/request";
import { userInputQuestionText } from "@/inbox/user-input-request";
import type { AppContext } from "@/app/context-types";

/** MCP view of one Inbox item. Answers happen in Slack or the dashboard. */
export const mcpInboxItemSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["notice", "action"]),
    status: z.enum(["open", "done", "dismissed"]),
    title: z.string(),
    body: z.string(),
    question: z.string().optional(),
    assignees: z
      .array(z.string())
      .describe("Names or emails. Empty when anyone can act."),
    canAct: z.boolean().describe("True when you can answer or dismiss it."),
    conversationIds: z.array(z.string()),
    subject: z
      .object({
        id: z.string(),
        title: z.string().optional(),
        url: z.string().optional(),
      })
      .strict()
      .optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    url: z.string().optional().describe("Dashboard link to answer it."),
  })
  .strict();

/**
 * Map an Inbox item payload to its MCP view. A subject shows only when it
 * is a web link.
 */
export function mcpInboxItem(
  app: Pick<AppContext, "config">,
  item: InboxItemPayload,
): z.input<typeof mcpInboxItemSchema> {
  const question = inboxItemQuestion(item.request);
  const url = getDashboardInboxItemLink(app, item.id);
  const subjectTitle = item.subject.object?.title;
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    body: item.body,
    ...(question ? { question: userInputQuestionText(question) } : undefined),
    assignees: item.assignedToEveryone
      ? []
      : item.assignees.map((person) => person.displayName ?? person.email),
    canAct: item.canAct,
    conversationIds: item.conversationIds,
    ...(item.subject.url
      ? {
          subject: {
            id: item.subject.id,
            ...(subjectTitle ? { title: subjectTitle } : undefined),
            url: item.subject.url,
          },
        }
      : undefined),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(url ? { url } : undefined),
  };
}
