import * as z from "zod";
import {
  inboxItemNoticeRequestSchema,
  inboxItemRequestSchema,
} from "@/inbox/request";
import { actorIdentitySchema } from "./thread";
import { inboxItemAnswerSchema, personSchema } from "@/inbox/schema";

/** The most questions that one read returns. */
export const THREAD_QUESTIONS_MAX_IDS = 50;

/** `GET /api/threads/:threadId/questions` query. */
export const threadQuestionsQuerySchema = z
  .object({
    /**
     * The question ids to read, comma separated, such as the asks of the
     * loaded transcript.
     */
    ids: z
      .string()
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1)).min(1).max(THREAD_QUESTIONS_MAX_IDS)),
  })
  .strict();

/**
 * One question or notice that an agent gave a person in the Conversation,
 * with its answer and when it closed.
 */
export const threadQuestionSchema = z
  .object({
    answer: inboxItemAnswerSchema.optional(),
    /**
     * The viewer's rights on its open Inbox item, which the answer acts on.
     * A reply answers it only when `canAct` and not `assignedToEveryone`.
     * Unset when it has no open item.
     */
    assignedToEveryone: z.boolean().optional(),
    canAct: z.boolean().optional(),
    canAnswer: z.boolean().optional(),
    answeredAt: z.string().datetime().optional(),
    /** Who answered. Unset when no known person did. */
    answeredBy: personSchema
      .pick({ displayName: true, email: true, userId: true })
      .optional(),
    body: z.string(),
    /** When it was answered, done, or dismissed. Unset while it is open. */
    closedAt: z.string().datetime().optional(),
    createdAt: z.string().datetime(),
    id: z.string().min(1),
    /** People that the title, body, and question mention. */
    mentions: z.array(actorIdentitySchema).optional(),
    /** The form and the related links. A notice has only the links. */
    request: z
      .union([inboxItemRequestSchema, inboxItemNoticeRequestSchema])
      .optional(),
    title: z.string(),
    /** The Turn that asked it, or last asked it again. */
    turnId: z.string().min(1).optional(),
    updatedAt: z.string().datetime(),
  })
  .strict();

/**
 * The asked questions of one Conversation, newest first. A requested id
 * that the Conversation did not ask is left out.
 */
export const threadQuestionsReportSchema = z
  .object({
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    questions: z.array(threadQuestionSchema),
  })
  .strict();

export type ThreadQuestion = z.infer<typeof threadQuestionSchema>;
export type ThreadQuestionsReport = z.infer<typeof threadQuestionsReportSchema>;
