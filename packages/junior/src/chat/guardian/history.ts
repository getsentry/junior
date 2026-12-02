import * as z from "zod";

// Markers that Guardian stored before it stopped rating risk and
// authorization still hold these ratings.
const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
const USER_AUTHORIZATION_LEVELS = ["high", "medium", "low", "unknown"] as const;

const priorRejectionSchema = z
  .object({
    decision: z.enum(["ask", "deny"]),
    input: z.record(z.string(), z.unknown()),
    reason: z.string().min(1),
    riskLevel: z.enum(RISK_LEVELS).optional(),
    tool: z
      .object({
        annotations: z.record(z.string(), z.unknown()).optional(),
        description: z.string(),
        dispatcherName: z.string().optional(),
        identity: z
          .object({
            id: z.string(),
            name: z.string(),
            plugin: z.string(),
          })
          .strict()
          .optional(),
        name: z.string(),
        proposalDescription: z.string().optional(),
        catalogSource: z
          .object({
            description: z.string(),
            id: z.string(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    userAuthorization: z.enum(USER_AUTHORIZATION_LEVELS).optional(),
  })
  .strict();
export type ToolActionPriorRejection = z.output<typeof priorRejectionSchema>;

const rejectionMarkerSchema = z
  .object({
    decision: z.enum(["ask", "deny"]),
    priorRejection: priorRejectionSchema,
    reason: z.string().min(1),
    riskLevel: z.enum(RISK_LEVELS).optional(),
    userAuthorization: z.enum(USER_AUTHORIZATION_LEVELS).optional(),
    version: z.literal(1),
  })
  .strict();
/**
 * Core-owned versioned transcript state for one rejected action. Stored
 * transcripts keep it, so a shape change needs a new version.
 */
export type ToolActionRejectionMarker = z.output<typeof rejectionMarkerSchema>;

const markedMessageSchema = z.object({
  details: z.object({ guardianActionRejection: rejectionMarkerSchema }),
});

/** Read a core-owned action rejection marker from one durable Pi message. */
export function getToolActionRejectionMarker(
  message: unknown,
): ToolActionRejectionMarker | undefined {
  return markedMessageSchema.safeParse(message).data?.details
    .guardianActionRejection;
}

/**
 * Consume and project one core-owned rejection into Pi's durable tool result.
 *
 * The marker field is reserved: tool-supplied values are stripped so only
 * state produced by the execution gate can survive into history.
 */
export function projectToolActionRejection<
  TResult extends { details?: unknown; isError?: boolean },
>(
  pending: Map<string, ToolActionRejectionMarker>,
  toolCallId: string,
  result: TResult,
): TResult {
  const rejection = pending.get(toolCallId);
  pending.delete(toolCallId);
  const details =
    typeof result.details === "object" &&
    result.details !== null &&
    !Array.isArray(result.details)
      ? result.details
      : undefined;
  const hasReservedMarker =
    details !== undefined && "guardianActionRejection" in details;
  if (!rejection && !hasReservedMarker) {
    return result;
  }
  const safeDetails = details
    ? Object.fromEntries(
        Object.entries(details).filter(
          ([key]) => key !== "guardianActionRejection",
        ),
      )
    : {};
  return {
    ...result,
    details: {
      ...safeDetails,
      ...(rejection ? { guardianActionRejection: rejection } : undefined),
    },
    ...(rejection ? { isError: true } : undefined),
  };
}
