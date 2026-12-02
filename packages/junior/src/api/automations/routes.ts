import type { AppContext } from "@/app/context-types";
import {
  readAutomationEventCatalog,
  previewAutomationSchedule,
} from "@/chat/automations/editor";
import { AutomationConflictError } from "@/chat/automations/revision";
import { zValidator } from "@hono/zod-validator";
import {
  activateViewerAutomationVersion,
  changeViewerAutomationLifecycle,
  deleteViewerTask,
  readViewerAutomationEdit,
  updateViewerAutomation,
} from "@/chat/automations/edit";
import { AutomationEditError } from "@/chat/automations/edit-rules";
import { Hono } from "hono";
import * as z from "zod";
import { emptyResponse, jsonResponse, throwApiError } from "@/api/http";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import type { JuniorApiEnv } from "@/api/route";
import { apiErrorSchema } from "@/api/schema/response";
import {
  automationLifecycleSchema,
  automationEventCatalogSchema,
  automationScheduleIntentSchema,
  automationSchedulePreviewSchema,
  automationEditSchema,
  automationEditErrorSchema,
  automationUpdateSchema,
  automationExecutionListSchema,
  automationListQuerySchema,
  automationListPageSchema,
  automationParamsSchema,
  automationRunListSchema,
  automationSummarySchema,
  automationVersionActivateSchema,
  automationVersionListSchema,
  automationVersionParamsSchema,
} from "@/api/schema/automation";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { attachAutomationMentions } from "./mentions";
import {
  readViewerAutomationExecutions,
  readViewerAutomationRuns,
  readViewerAutomations,
  readViewerAutomationSummary,
  readViewerAutomationVersions,
  ViewerTaskNotFoundError,
} from "@/chat/automations/read";

/** Translate expected edit failures; unexpected failures stay at the API boundary. */
function editErrorResponse(error: unknown): Response {
  if (error instanceof ViewerTaskNotFoundError) {
    return jsonResponse(
      automationEditErrorSchema,
      { error: "Automation was not found.", code: "not_found" },
      { status: 404 },
    );
  }
  if (error instanceof AutomationConflictError) {
    return jsonResponse(
      automationEditErrorSchema,
      { error: error.message, code: "conflict" },
      { status: 409 },
    );
  }
  if (error instanceof AutomationEditError) {
    return jsonResponse(
      automationEditErrorSchema,
      {
        error: error.message,
        code: "invalid_edit",
        ...(error.field
          ? { fields: { [error.field]: [error.message] } }
          : undefined),
      },
      { status: 400 },
    );
  }
  throw error;
}

/** Position after the last row of a `sort=activity` page. */
const automationListCursorSchema = z
  .object({
    activityAtMs: z.number().int().nonnegative(),
    id: z.string().min(1),
  })
  .strict();

/** Create authenticated native task list and action routes. */
export function createAutomationRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.get(
    "/",
    requireViewer,
    validateRequest(
      "query",
      automationListQuerySchema,
      "Invalid task list query.",
    ),
    async (context) => {
      const user = context.get("viewer");
      const query = context.req.valid("query");
      if (query.cursor && query.sort !== "activity") {
        throwApiError(400, "A cursor pages only sort=activity.");
      }
      const after = query.cursor
        ? decodePageCursor(
            automationListCursorSchema,
            query.cursor,
            "Invalid Automation list cursor.",
          )
        : undefined;
      const { next, ...list } = await readViewerAutomations(
        options.app,
        user,
        query,
        after,
      );
      return jsonResponse(automationListPageSchema, {
        ...list,
        automations: await attachAutomationMentions(
          options.app,
          options.app.sql,
          list.automations,
        ),
        ...(next
          ? { nextCursor: encodePageCursor(automationListCursorSchema, next) }
          : undefined),
      });
    },
  );
  app.get("/event-catalog", requireViewer, () => {
    return jsonResponse(
      automationEventCatalogSchema,
      readAutomationEventCatalog(options.app),
    );
  });
  app.post(
    "/:id/preview",
    requireViewer,
    validateRequest(
      "json",
      automationScheduleIntentSchema,
      "Invalid schedule.",
    ),
    async (context) => {
      try {
        return jsonResponse(
          automationSchedulePreviewSchema,
          await previewAutomationSchedule(
            options.app,
            context.get("viewer"),
            context.req.param("id"),
            context.req.valid("json"),
          ),
        );
      } catch (error) {
        return editErrorResponse(error);
      }
    },
  );
  app.get("/runs", requireViewer, async (context) => {
    const user = context.get("viewer");
    return jsonResponse(
      automationRunListSchema,
      await readViewerAutomationRuns(options.app, user),
    );
  });
  app.get(
    "/:id/executions",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid task."),
    async (context) => {
      const user = context.get("viewer");
      const params = context.req.valid("param");
      try {
        return jsonResponse(
          automationExecutionListSchema,
          await readViewerAutomationExecutions(options.app, user, params.id),
        );
      } catch (error) {
        if (error instanceof ViewerTaskNotFoundError) {
          return jsonResponse(
            apiErrorSchema,
            { error: error.message },
            { status: 404 },
          );
        }
        throw error;
      }
    },
  );
  app.get(
    "/:id/versions",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid Automation."),
    async (context) => {
      const { id } = context.req.valid("param");
      try {
        return jsonResponse(
          automationVersionListSchema,
          await readViewerAutomationVersions(
            options.app,
            context.get("viewer"),
            id,
          ),
        );
      } catch (error) {
        if (error instanceof ViewerTaskNotFoundError) {
          return jsonResponse(
            apiErrorSchema,
            { error: error.message },
            { status: 404 },
          );
        }
        throw error;
      }
    },
  );
  app.post(
    "/:id/versions/:version/activate",
    requireViewer,
    validateRequest(
      "param",
      automationVersionParamsSchema,
      "Invalid Automation version.",
    ),
    validateRequest(
      "json",
      automationVersionActivateSchema,
      "Invalid version activation.",
    ),
    async (context) => {
      const { id, version } = context.req.valid("param");
      try {
        return jsonResponse(
          automationEditSchema,
          await activateViewerAutomationVersion(
            options.app,
            context.get("viewer"),
            id,
            {
              version,
              revision: context.req.valid("json").revision,
            },
          ),
        );
      } catch (error) {
        return editErrorResponse(error);
      }
    },
  );
  app.get(
    "/:id/edit",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid Automation."),
    async (context) => {
      const { id } = context.req.valid("param");
      try {
        return jsonResponse(
          automationEditSchema,
          await readViewerAutomationEdit(
            options.app,
            context.get("viewer"),
            id,
          ),
        );
      } catch (error) {
        return editErrorResponse(error);
      }
    },
  );
  app.post(
    "/:id/lifecycle",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid Automation."),
    validateRequest(
      "json",
      automationLifecycleSchema,
      "Invalid lifecycle action.",
    ),
    async (context) => {
      const { id } = context.req.valid("param");
      try {
        return jsonResponse(
          automationEditSchema,
          await changeViewerAutomationLifecycle(
            options.app,
            context.get("viewer"),
            id,
            context.req.valid("json"),
          ),
        );
      } catch (error) {
        return editErrorResponse(error);
      }
    },
  );
  app.patch(
    "/:id",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid Automation."),
    zValidator("json", automationUpdateSchema, (result) => {
      if (!result.success) {
        const fields: Record<string, string[]> = {};
        for (const issue of result.error.issues) {
          const field = issue.path.join(".") || "save";
          (fields[field] ??= []).push(issue.message);
        }
        return jsonResponse(
          automationEditErrorSchema,
          { error: "Invalid Automation edit.", code: "invalid_edit", fields },
          { status: 400 },
        );
      }
      return undefined;
    }),
    async (context) => {
      const { id } = context.req.valid("param");
      const input = context.req.valid("json");
      try {
        return jsonResponse(
          automationEditSchema,
          await updateViewerAutomation(
            options.app,
            context.get("viewer"),
            id,
            input,
          ),
        );
      } catch (error) {
        return editErrorResponse(error);
      }
    },
  );
  app.get("/:id", requireViewer, async (context) => {
    const automation = await readViewerAutomationSummary(
      options.app,
      context.get("viewer"),
      context.req.param("id"),
    );
    return automation
      ? jsonResponse(
          automationSummarySchema,
          (
            await attachAutomationMentions(options.app, options.app.sql, [
              automation,
            ])
          )[0]!,
        )
      : jsonResponse(
          apiErrorSchema,
          { error: "Automation was not found." },
          { status: 404 },
        );
  });
  app.delete(
    "/:id",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid task."),
    async (context) => {
      const user = context.get("viewer");
      const params = context.req.valid("param");
      try {
        await deleteViewerTask(options.app, user, params.id);
        return emptyResponse();
      } catch (error) {
        if (error instanceof ViewerTaskNotFoundError) {
          return jsonResponse(
            apiErrorSchema,
            { error: error.message },
            { status: 404 },
          );
        }
        throw error;
      }
    },
  );
  return app;
}
