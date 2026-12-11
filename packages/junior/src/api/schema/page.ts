import * as z from "zod";

/**
 * The input fields of a paged list read. Each list takes `cursor` and
 * `limit`, and returns `nextCursor` while more rows follow.
 */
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

/** The position of the next page, while more rows follow. */
export const nextCursorSchema = z
  .string()
  .min(1)
  .optional()
  .describe("Set when more rows follow. Pass it as `cursor` to read them.");
