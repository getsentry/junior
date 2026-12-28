import { Hono } from "hono";
import { jsonResponse } from "@/operations/http";
import type { JuniorApiEnv } from "@/operations/route-env";
import { apiErrorSchema } from "@/operations/schema/response";
import {
  inboxItemActionSchema,
  inboxItemParamsSchema,
  inboxItemSchema,
} from "@/inbox/schema";
import { validateRequest } from "@/operations/validation";
import { requireViewer } from "@/operations/viewer";
import { inboxItemReaderForUser } from "@/inbox-items/access";
import { actOnInboxItem } from "@/inbox/actions";
import { InboxItemActionError } from "@/inbox-items/action-error";
import type { InboxItemDelivery } from "@/inbox/changes";
import { clearInboxWakeReasons } from "@/inbox-items/snoozes";
import type { OperationServices } from "@/operations/operation";
import { INBOX_ITEM_ERROR_STATUS } from "@/inbox-items/action-error";
import { inboxItemPayloads } from "./payload";

function actionErrorResponse(error: unknown): Response {
  if (error instanceof InboxItemActionError) {
    return jsonResponse(
      apiErrorSchema,
      { error: error.message },
      { status: INBOX_ITEM_ERROR_STATUS[error.code] },
    );
  }
  throw error;
}

export const INBOX_ITEMS_API_PATH = "/api/inbox-items";

export function createInboxItemRoutes(
  services: OperationServices & { delivery: InboxItemDelivery },
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.post(
    "/:id/actions",
    requireViewer,
    validateRequest("param", inboxItemParamsSchema, "Invalid inbox item."),
    validateRequest("json", inboxItemActionSchema, "Invalid action."),
    async (context) => {
      const viewer = context.get("viewer");
      const body = context.req.valid("json");
      const { id } = context.req.valid("param");
      try {
        const item = await actOnInboxItem(services.app, {
          action: body.action,
          delivery: services.delivery,
          id,
          user: viewer,
          ...(body.action === "submit"
            ? { answer: { ...body.answer, requestId: id } }
            : undefined),
          ...(body.action === "done" && body.id
            ? { kindAction: body.id }
            : undefined),
        });
        await clearInboxWakeReasons(services.app.sql.db(), {
          inboxItemIds: [id],
          userId: viewer.id,
        });
        const [payload] = await inboxItemPayloads(
          services.app,
          [item],
          viewer,
          inboxItemReaderForUser(viewer),
        );
        return jsonResponse(inboxItemSchema, payload!);
      } catch (error) {
        return actionErrorResponse(error);
      }
    },
  );
  return app;
}
