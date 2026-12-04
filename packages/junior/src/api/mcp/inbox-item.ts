/**
 * Own the MCP view of one Inbox item, shared by the inbox item tools.
 *
 * MCP Inbox items stay read-only. An answer sends a message to the linked
 * Conversations, which can start a Turn. A dismiss starts no Turn.
 */
import * as z from "zod";
import { getDashboardInboxItemLink } from "@/chat/dashboard-link";
import { canActOnInboxItem, itemNeedsUser } from "@/chat/inbox-items/access";
import type { InboxItem } from "@/chat/inbox-items/store";
import type { ViewerInboxSnooze } from "@/chat/inbox-snoozes/store";
import type { InboxSubjectView } from "@/api/inbox-items/resolve-subjects";
import { subjectKey } from "@/chat/inbox-items/subject-links";
import { inboxItemQuestion } from "@/chat/inbox-items/request";
import { userInputQuestionText } from "@/chat/inbox-items/user-input-request";
import type { AppContext } from "@/app/context-types";
import { inboxItemHeadline } from "@/chat/inbox-items/subject-heads";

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
    needsViewer: z
      .boolean()
      .describe(
        "True when it waits on you: an open action item assigned to you that you did not snooze.",
      ),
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
 * Map an Inbox item to its MCP view for one user. A subject shows only when
 * it is a web link. Its title comes from the user's card of the link
 * (`resolveInboxItemSubjects`). `needsViewer` follows the Inbox badge
 * (`inboxItemNeedsUserNow`): a snoozed item does not count until it wakes.
 */
export function mcpInboxItem(
  app: Pick<AppContext, "config">,
  item: InboxItem,
  userId: string,
  views: ReadonlyMap<string, InboxSubjectView>,
  snoozed: ReadonlyMap<string, ViewerInboxSnooze>,
): z.output<typeof mcpInboxItemSchema> {
  const url = getDashboardInboxItemLink(app, item.id);
  const view = views.get(subjectKey(item.subject));
  const question = inboxItemQuestion(item.request);
  const subjectUrl = view?.url;
  const subjectTitle = view?.object?.title;
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: inboxItemHeadline(item),
    body: item.body,
    ...(question ? { question: userInputQuestionText(question) } : undefined),
    assignees: item.assignedToEveryone
      ? []
      : item.assignees.map((person) => person.displayName ?? person.email),
    canAct: canActOnInboxItem(item, userId),
    needsViewer: itemNeedsUser(item, userId) && !snoozed.has(item.id),
    conversationIds: item.conversationIds,
    ...(subjectUrl
      ? {
          subject: {
            id: item.subject.id,
            ...(subjectTitle ? { title: subjectTitle } : undefined),
            url: subjectUrl,
          },
        }
      : undefined),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    ...(url ? { url } : undefined),
  };
}
