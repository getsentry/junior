import { HTTPException } from "hono/http-exception";
import * as z from "zod";
import { AutomationEditError } from "@/automations/edit-rules";
import { ViewerTaskNotFoundError } from "@/automations/read";
import { AutomationConflictError } from "@/automations/revision";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { jsonResponse } from "@/operations/http";
import { automationEditErrorSchema } from "../schema";

function throwAutomationError(
  status: 400 | 404 | 409,
  body: z.input<typeof automationEditErrorSchema>,
  cause: unknown,
): never {
  throw new HTTPException(status, {
    cause,
    message: body.error,
    res: jsonResponse(automationEditErrorSchema, body, { status }),
  });
}

export async function mapAutomationErrors<T>(
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ViewerTaskNotFoundError) {
      throwAutomationError(
        404,
        { error: "Automation was not found.", code: "not_found" },
        error,
      );
    }
    if (error instanceof AutomationConflictError) {
      throwAutomationError(
        409,
        { error: error.message, code: "conflict" },
        error,
      );
    }
    if (error instanceof AutomationEditError) {
      throwAutomationError(
        400,
        {
          error: error.message,
          code: "invalid_edit",
          ...(error.field
            ? { fields: { [error.field]: [error.message] } }
            : undefined),
        },
        error,
      );
    }
    if (error instanceof ToolInputError) {
      throwAutomationError(
        400,
        { error: error.message, code: "invalid_edit" },
        error,
      );
    }
    throw error;
  }
}
