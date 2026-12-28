import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import type * as z from "zod";
import { invalidRequestMessage, throwApiError } from "./http";

export function validateRequest<
  TTarget extends keyof ValidationTargets,
  TSchema extends z.ZodType,
>(target: TTarget, schema: TSchema, message: string) {
  return zValidator(target, schema, (result) => {
    if (!result.success) {
      throwApiError(
        400,
        invalidRequestMessage(message, result.error),
        result.error,
      );
    }
  });
}
