import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import * as z from "zod";

export const juniorToolContinuationSchema = z
  .object({
    arguments: z.record(z.string(), z.unknown()),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const juniorToolBoundContinuationSchema =
  juniorToolContinuationSchema.extend({
    tool_name: z.string().min(1),
  });

export const juniorToolOutputSchema = z
  .object({
    target: z.string().min(1).optional(),
    truncated: z.boolean().optional(),
    timed_out: z.boolean().optional(),
    awaits_answer: z.literal(true).optional(),
    continuation: juniorToolContinuationSchema.optional(),
  })
  .passthrough();

export type JuniorToolOutput = z.output<typeof juniorToolOutputSchema>;

export interface JuniorToolOutputEnvelope<TDetails = unknown> {
  content: [TextContent, ...(TextContent | ImageContent)[]];
  details: TDetails;
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, sortJsonValue(item)]),
  );
}

const continuationDetailsSchema = z.looseObject({
  continuation: z.looseObject({}),
});

export function injectContinuationToolName(
  details: unknown,
  toolName: string,
): unknown {
  const parsed = continuationDetailsSchema.safeParse(details);
  if (!parsed.success) {
    return details;
  }
  return {
    ...parsed.data,
    continuation: juniorToolBoundContinuationSchema.parse({
      ...parsed.data.continuation,
      tool_name: toolName,
    }),
  };
}

export interface JuniorTextToolOutputEnvelope<TDetails = unknown> {
  content: [TextContent];
  details: TDetails;
}

export function makeStructuredToolOutput<TDetails>(
  details: TDetails,
): JuniorTextToolOutputEnvelope<TDetails>;
export function makeStructuredToolOutput<TDetails>(
  details: TDetails,
  options: { content: Array<TextContent | ImageContent> },
): JuniorToolOutputEnvelope<TDetails>;
export function makeStructuredToolOutput<TDetails>(
  details: TDetails,
  options: { content?: Array<TextContent | ImageContent> } = {},
): JuniorToolOutputEnvelope<TDetails> | JuniorTextToolOutputEnvelope<TDetails> {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(sortJsonValue(details)),
      },
      ...(options.content ?? []),
    ],
    details,
  };
}
