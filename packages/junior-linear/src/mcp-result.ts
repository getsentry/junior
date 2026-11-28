/** Read the JSON that hosted Linear MCP tools return. */
import type { PluginMcpContent } from "@sentry/junior-plugin-api";
import type * as z from "zod";

/**
 * Parse a Linear MCP result with `schema`: its structured content, or else
 * the first text part that is JSON of that shape. Prose is never parsed.
 */
export function readLinearResult<T extends z.ZodType>(
  result: {
    content?: PluginMcpContent[] | undefined;
    structuredContent?: unknown;
  },
  schema: T,
): z.ZodSafeParseResult<z.output<T>> {
  if (result.structuredContent !== undefined) {
    return schema.safeParse(result.structuredContent);
  }
  for (const part of result.content ?? []) {
    if (part.type !== "text") continue;
    let value: unknown;
    try {
      value = JSON.parse(part.text);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed;
  }
  return schema.safeParse(undefined);
}
