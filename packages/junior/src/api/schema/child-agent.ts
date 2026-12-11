import * as z from "zod";
import { CHILD_AGENT_RESULTS } from "@/chat/child-agents/results";
import { threadChildAgentTotalsSchema } from "./child-agent-totals";
import { threadReportStatusSchema } from "@/threads/schema/status";
import {
  threadAuxiliaryCostsSchema,
  threadUsageSchema,
} from "@/threads/schema/thread";

/**
 * One direct child agent of a Conversation, from its stored agent config.
 *
 * Viewers who cannot see private content get the status, time, and usage, but
 * not the name or title. A visible child always has a title, null when its
 * spawn gave none. Usage covers the child Conversation and all its own child
 * agents, like the detail of that child Conversation. Archived children stay
 * in the report.
 */
export const threadChildAgentSchema = z
  .object({
    auxiliaryCosts: threadAuxiliaryCostsSchema.optional(),
    /** When the child was archived for everyone, or null. */
    archivedAt: z.string().datetime().nullable(),
    childAgentTotals: threadChildAgentTotalsSchema.optional(),
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    cumulativeDurationMs: z.number(),
    cumulativeUsage: threadUsageSchema.optional(),
    kind: z.enum(["thread", "task"]),
    /** How its newest finished Turn that was not stopped ended. */
    lastResult: z.enum(CHILD_AGENT_RESULTS).optional(),
    name: z.string().min(1).optional(),
    redacted: z.literal(true).optional(),
    /** The child's own status. */
    status: threadReportStatusSchema,
    title: z.string().min(1).nullable().optional(),
    /** The roll-up of the child's tree. */
    treeState: threadReportStatusSchema,
    updatedAt: z.string().datetime(),
    /** The child or one of its own children watches for an Event or Timer. */
    watching: z.boolean(),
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

/** Direct child agents of one Conversation, newest activity first. */
export const threadChildAgentsReportSchema = z
  .object({
    agents: z.array(threadChildAgentSchema),
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
  })
  .strict();

export type ThreadChildAgent = z.infer<typeof threadChildAgentSchema>;
export type ThreadChildAgentsReport = z.infer<
  typeof threadChildAgentsReportSchema
>;
