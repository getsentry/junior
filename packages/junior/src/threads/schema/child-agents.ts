import * as z from "zod";
import { threadChildAgentTotalsSchema } from "@/threads/schema/child-agent-totals";
import { threadReportStatusSchema } from "@/threads/schema/status";
import {
  threadAuxiliaryCostsSchema,
  threadUsageSchema,
} from "@/threads/schema/thread";

export const CHILD_AGENT_RESULTS = ["done", "blocked", "failed"] as const;

export type ChildAgentResult = (typeof CHILD_AGENT_RESULTS)[number];

export const threadChildAgentSchema = z
  .object({
    auxiliaryCosts: threadAuxiliaryCostsSchema.optional(),
    archivedAt: z.string().datetime().nullable(),
    childAgentTotals: threadChildAgentTotalsSchema.optional(),
    threadId: z.string().min(1),
    cumulativeDurationMs: z.number(),
    cumulativeUsage: threadUsageSchema.optional(),
    kind: z.enum(["thread", "task"]),
    lastResult: z.enum(CHILD_AGENT_RESULTS).optional(),
    name: z.string().min(1).optional(),
    redacted: z.literal(true).optional(),
    status: threadReportStatusSchema,
    title: z.string().min(1).nullable().optional(),
    treeState: threadReportStatusSchema,
    updatedAt: z.string().datetime(),
    watching: z.boolean(),
    workingSince: z.string().datetime().optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.title === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "child agent title must be set or explicitly redacted",
      });
    }
    if (data.redacted && data.name) {
      context.addIssue({
        code: "custom",
        message: "redacted child agents must not expose a name",
      });
    }
  });

export const threadChildAgentsReportSchema = z
  .object({
    agents: z.array(threadChildAgentSchema),
    threadId: z.string().min(1),
  })
  .strict();

export type ThreadChildAgent = z.infer<typeof threadChildAgentSchema>;
export type ThreadChildAgentsReport = z.infer<
  typeof threadChildAgentsReportSchema
>;
