import * as z from "zod";

export function pageInputFields(limit: { default: number; max: number }) {
  return {
    cursor: z
      .string()
      .min(1)
      .max(1_000)
      .optional()
      .describe("`nextCursor` from the page before."),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(limit.max)
      .default(limit.default)
      .describe(`Rows per page, up to ${limit.max}.`),
  };
}

export const nextCursorSchema = z
  .string()
  .min(1)
  .optional()
  .describe("Set when more rows follow. Pass it as `cursor` to read them.");
