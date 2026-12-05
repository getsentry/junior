import type { AppContext } from "@/app/context-types";
import {
  readAutomationEventCatalog,
  previewAutomationSchedule,
} from "@/chat/automations/editor";
import { zValidator } from "@hono/zod-validator";
import { readViewerAutomationEdit } from "@/chat/automations/edit";
import { Hono } from "hono";
import * as z from "zod";
import { jsonResponse, throwApiError } from "@/api/http";
import { operationRoute, serveOperation } from "@/api/operation";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import type { JuniorApiEnv } from "@/api/route";
import { apiErrorSchema } from "@/api/schema/response";
import {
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
} from "@/api/schema/automation";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { attachAutomationMentions } from "./mentions";
import {
  activateAutomationVersionOperation,
  createAutomationOperation,
  mapAutomationErrors,
  deleteAutomationOperation,
  listAutomationRunsOperation,
  listAutomationVersionsOperation,
  runAutomationNowOperation,
  setAutomationLifecycleOperation,
  updateAutomationOperation,
} from "./operations";
import {
  readViewerAutomationExecutions,
  readViewerAutomationRuns,
  readViewerAutomations,
  readViewerAutomationSummary,
  ViewerTaskNotFoundError,
} from "@/chat/automations/read";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";

/** Position after the last row of a `sort=activity` page. */
const automationListCursorSchema = z
  .object({
    activityAtMs: z.number().int().nonnegative(),
    id: z.string().min(1),
  })
  .strict();

/** Where the API mounts these routes. */
export const AUTOMATIONS_API_PATH = "/api/automations";

/** Create authenticated native task list and action routes. */
export function createAutomationRoutes(options: {
  app: AppContext;
  queue: ConversationWorkQueue;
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
  serveOperation(app, AUTOMATIONS_API_PATH, createAutomationOperation, options);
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
    async (context) =>
      jsonResponse(
        automationSchedulePreviewSchema,
        await mapAutomationErrors(() =>
          previewAutomationSchedule(
            options.app,
            context.get("viewer"),
            context.req.param("id"),
            context.req.valid("json"),
          ),
        ),
      ),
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
  serveOperation(
    app,
    AUTOMATIONS_API_PATH,
    listAutomationRunsOperation,
    options,
  );
  serveOperation(
    app,
    AUTOMATIONS_API_PATH,
    listAutomationVersionsOperation,
    options,
  );
  serveOperation(
    app,
    AUTOMATIONS_API_PATH,
    activateAutomationVersionOperation,
    options,
  );
  app.get(
    "/:id/edit",
    requireViewer,
    validateRequest("param", automationParamsSchema, "Invalid Automation."),
    async (context) => {
      const { id } = context.req.valid("param");
      return jsonResponse(
        automationEditSchema,
        await mapAutomationErrors(() =>
          readViewerAutomationEdit(options.app, context.get("viewer"), id),
        ),
      );
    },
  );
  serveOperation(
    app,
    AUTOMATIONS_API_PATH,
    setAutomationLifecycleOperation,
    options,
  );
  serveOperation(app, AUTOMATIONS_API_PATH, runAutomationNowOperation, options);
  const updateRoute = operationRoute(
    AUTOMATIONS_API_PATH,
    updateAutomationOperation,
  );
  app.on(
    updateRoute.method,
    updateRoute.path,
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
    // Validation above names the failing fields, which the operation's own
    // input check does not.
    async (context) =>
      jsonResponse(
        updateAutomationOperation.output,
        await updateAutomationOperation.run(
          context.get("viewer"),
          { ...context.req.valid("json"), id: context.req.valid("param").id },
          options,
        ),
      ),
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
  serveOperation(app, AUTOMATIONS_API_PATH, deleteAutomationOperation, options);
  return app;
}
