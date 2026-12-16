import * as z from "zod";
import { savedUserInputRequestSchema } from "@/inbox/user-input-request";

export const inboxItemRelatedLinkSchema = z
  .object({
    conversationId: z.string().min(1).max(500).optional(),
    label: z.string().min(1).max(120),
    note: z.string().min(1).max(200).optional(),
    url: z.string().min(1).max(2000).optional(),
  })
  .strict()
  .refine(
    (entry) =>
      (entry.url === undefined) !== (entry.conversationId === undefined),
    "A related link has a `url` or a `conversationId`, not both.",
  );

export const inboxItemRequestSchema = savedUserInputRequestSchema.safeExtend({
  related: z.array(inboxItemRelatedLinkSchema).optional(),
  /** Stored direct child of the Lead that asked this question. */
  answerToChildId: z.string().min(1).optional(),
  leadRequestSeq: z.number().int().nonnegative().optional(),
});

export type InboxItemRequest = z.output<typeof inboxItemRequestSchema>;

export const inboxItemNoticeRequestSchema = z
  .object({ related: z.array(inboxItemRelatedLinkSchema) })
  .strict();

export type InboxItemNoticeRequest = z.output<
  typeof inboxItemNoticeRequestSchema
>;

export function inboxItemQuestion(
  request: InboxItemRequest | InboxItemNoticeRequest | null | undefined,
): InboxItemRequest | undefined {
  return request && "fields" in request ? request : undefined;
}

export const ASK_TOOL_NAMES: ReadonlySet<string> = new Set([
  "askUserQuestion",
  "addInboxItem",
  "addReviewItem",
]);

const ASK_SUBJECT_PREFIX = "askUserQuestion:";

export function askQuestionId(threadId: string, toolCallId: string) {
  return `${ASK_SUBJECT_PREFIX}${threadId}:${toolCallId}`;
}

export function askToolCallId(
  questionId: string,
  threadId: string,
): string | undefined {
  const prefix = askQuestionId(threadId, "");
  return questionId.startsWith(prefix) && questionId.length > prefix.length
    ? questionId.slice(prefix.length)
    : undefined;
}
