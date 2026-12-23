import * as z from "zod";
import {
  inboxItemNoticeRequestSchema,
  inboxItemRequestSchema,
} from "@/questions/request";
import { actorIdentitySchema } from "@/chat/identities/schema/actor-identity";
import { inboxItemAnswerSchema, personSchema } from "@/inbox/schema";

export const THREAD_QUESTIONS_MAX_IDS = 50;

export const threadQuestionsQuerySchema = z
  .object({
    ids: z
      .string()
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1)).min(1).max(THREAD_QUESTIONS_MAX_IDS)),
  })
  .strict();

export const threadQuestionSchema = z
  .object({
    answer: inboxItemAnswerSchema.optional(),
    assignedToEveryone: z.boolean().optional(),
    canAct: z.boolean().optional(),
    canAnswer: z.boolean().optional(),
    answeredAt: z.string().datetime().optional(),
    answeredBy: personSchema
      .pick({ displayName: true, email: true, userId: true })
      .optional(),
    body: z.string(),
    closedAt: z.string().datetime().optional(),
    createdAt: z.string().datetime(),
    id: z.string().min(1),
    mentions: z.array(actorIdentitySchema).optional(),
    request: z
      .union([inboxItemRequestSchema, inboxItemNoticeRequestSchema])
      .optional(),
    title: z.string(),
    turnId: z.string().min(1).optional(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const threadQuestionsReportSchema = z
  .object({
    threadId: z.string().min(1),
    questions: z.array(threadQuestionSchema),
  })
  .strict();

export type ThreadQuestion = z.infer<typeof threadQuestionSchema>;
export type ThreadQuestionsReport = z.infer<typeof threadQuestionsReportSchema>;
