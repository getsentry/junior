import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import type { InboxItemDelivery, ShowInboxItem } from "@/inbox/changes";
import { canReadInboxItem, type InboxItemAgentScope } from "@/inbox/access";
import { EVERYONE_ASSIGNEE, type FindMentionedUserId } from "@/inbox/assignees";
import {
  inboxItemRequestSchema,
  type InboxItemNoticeRequest,
  type InboxItemRequest,
} from "@/inbox/request";
import {
  USER_INPUT_LIMITS,
  type UserInputField,
} from "@/inbox/user-input-request";
import { getDashboardInboxItemLink } from "@/chat/dashboard-link";
import { parseToolInput } from "@/chat/tool-support/zod-tool";
import { getInboxItem, ownerThreadId, type InboxItem } from "@/inbox/store";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { inboxItemHeadline } from "./subject-heads";

export const INBOX_TOOL_SOURCE = {
  id: "inbox",
  description: "Update and search Inbox items: work that needs a person.",
} as const;

export const threadIdsSchema = z
  .array(z.string().trim().min(1).max(500))
  .max(10);

export type InboxItemToolContext = Pick<
  ToolRuntimeContext,
  | "lead"
  | "actorIsApp"
  | "app"
  | "conversationId"
  | "resolveActorIdentity"
  | "source"
  | "turnId"
>;

export interface InboxItemToolServices {
  findMentionedUserId: FindMentionedUserId;
  queue: () => ThreadWorkQueue;
  show: ShowInboxItem;
}

export function inboxItemDelivery(
  services: InboxItemToolServices,
): InboxItemDelivery {
  return { queue: services.queue(), show: services.show };
}

export function ownerLinks(item: InboxItem | undefined): string[] {
  const threadId = item ? ownerThreadId(item) : undefined;
  return threadId ? [threadId] : [];
}

export async function readableItem(
  app: Pick<AppContext, "plugins" | "sql">,
  id: string,
  scope: InboxItemAgentScope,
): Promise<InboxItem> {
  const item = await getInboxItem(app.sql.db(), id);
  if (!item || !canReadInboxItem(item, scope.reader)) {
    throw new ToolInputError(
      `Inbox item ${id} is not found. Use searchInboxItems to find its id.`,
    );
  }
  return item;
}

export function itemResult(app: Pick<AppContext, "config">, item: InboxItem) {
  const url = getDashboardInboxItemLink(app, item.id);
  return {
    id: item.id,
    ...(url ? { url } : undefined),
    kind: item.kind,
    status: item.status,
    title: inboxItemHeadline(item),
    body: item.body,
    assignees: [
      ...(item.assignedToEveryone ? [EVERYONE_ASSIGNEE] : []),
      ...item.assignees.map((assignee) => assignee.email),
    ],
    thread_ids: item.conversationIds,
    visibility: item.visibility,
    updated_at: item.updatedAt.toISOString(),
    subject: item.subject,
    ...(item.addedByAutomationId
      ? { automation_id: item.addedByAutomationId }
      : undefined),
    ...(item.request ? { request: requestResult(item.request) } : undefined),
    ...(item.answer ? { answer: item.answer } : undefined),
    ...(item.closedAt
      ? {
          closed_at: item.closedAt.toISOString(),
          closed_by:
            (item.answer ? item.answeredBy : item.closedBy)?.email ?? "agent",
        }
      : undefined),
    ...(item.closeReason ? { close_reason: item.closeReason } : undefined),
  };
}

function requestResult({
  related,
  ...question
}: InboxItemRequest | InboxItemNoticeRequest) {
  return {
    ...("fields" in question
      ? {
          fields: question.fields,
          ...(question.question ? { question: question.question } : undefined),
        }
      : question),
    ...(related
      ? {
          related: related.map(({ conversationId, ...entry }) => ({
            ...entry,
            ...(conversationId ? { thread_id: conversationId } : undefined),
          })),
        }
      : undefined),
  };
}

const RECOMMENDED_SUFFIX = /\s*\(recommended\)$/i;
const MAX_TITLE_CHARS = 200;

const questionOptionSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(USER_INPUT_LIMITS.maxLabelChars)
      .describe(
        "The choice the person picks, 1-5 words. The answer uses this text.",
      ),
    description: z
      .string()
      .trim()
      .min(1)
      .max(USER_INPUT_LIMITS.maxDescriptionChars)
      .describe("What this choice means or what happens if it is picked."),
  })
  .strict();

export const questionsSchema = z
  .array(
    z
      .object({
        question: z
          .string()
          .trim()
          .min(1)
          .max(USER_INPUT_LIMITS.maxFieldDescriptionChars)
          .describe(
            "The complete question, clear and specific, ending with a question mark.",
          ),
        header: z
          .string()
          .trim()
          .min(1)
          .max(12)
          .describe(
            "A very short label for the question, max 12 characters, such as `Approach`.",
          ),
        options: z
          .array(questionOptionSchema)
          .min(USER_INPUT_LIMITS.minOptions)
          .max(4)
          .describe(
            'The 2-4 choices. Put the recommended one first and end its label with "(Recommended)". Do not add an "Other" choice: the person can always write their own answer.',
          ),
        multiSelect: z
          .boolean()
          .nullable()
          .optional()
          .describe(
            "True lets the person pick more than one choice. Default false.",
          ),
      })
      .strict(),
  )
  .min(1)
  .max(USER_INPUT_LIMITS.maxFields)
  .describe(
    "The questions to ask, 1-4. Ask each decision as its own question, with its own choices, not several decisions in one question.",
  );

export interface QuestionContent {
  body: string;
  request: InboxItemRequest;
  title: string;
}

export function cutInboxItemTitle(text: string): string {
  return text.length <= MAX_TITLE_CHARS
    ? text
    : `${text.slice(0, MAX_TITLE_CHARS - 1)}…`;
}

export function questionContent(
  questions: z.output<typeof questionsSchema>,
): QuestionContent {
  const fields: UserInputField[] = questions.map((entry, index) => ({
    id: `q${index + 1}`,
    label: entry.header,
    description: entry.question,
    kind: entry.multiSelect ? "multi_choice" : "choice",
    options: entry.options.map((option) => {
      const label = option.label.replace(RECOMMENDED_SUFFIX, "").trim();
      return {
        label: label || option.label,
        description: option.description,
        ...(label && label !== option.label
          ? { recommended: true }
          : undefined),
      };
    }),
  }));
  const request = parseToolInput(inboxItemRequestSchema, { fields });
  return {
    body: questions.map((entry) => entry.question).join("\n\n"),
    request,
    title: cutInboxItemTitle(
      questions.length === 1
        ? questions[0]!.question
        : questions.map((entry) => entry.header).join(" · "),
    ),
  };
}
