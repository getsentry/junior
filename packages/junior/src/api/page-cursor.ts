import type * as z from "zod";
import { throwApiError } from "./http";

export function encodePageCursor<Schema extends z.ZodType>(
  schema: Schema,
  position: z.input<Schema>,
): string {
  return Buffer.from(JSON.stringify(schema.parse(position)), "utf8").toString(
    "base64url",
  );
}

export function decodePageCursor<Schema extends z.ZodType>(
  schema: Schema,
  value: string,
  message: string,
): z.output<Schema> {
  try {
    return schema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
  } catch (error) {
    throwApiError(400, message, error);
  }
}
