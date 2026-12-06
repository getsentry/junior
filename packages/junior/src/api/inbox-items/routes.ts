import { Hono } from "hono";
import { jsonResponse } from "@/api/http";
import type { JuniorApiEnv } from "@/api/route";
import { apiErrorSchema } from "@/api/schema/response";
import {
  inboxItemActionSchema,
  inboxItemParamsSchema,
  inboxItemSchema,
} from "@/api/schema/inbox-item";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { inboxItemReaderForUser } from "@/chat/inbox-items/access";
import {
  actOnInboxItem,
  InboxItemActionError,
} from "@/chat/inbox-items/actions";
import type { InboxItemDelivery } from "@/chat/inbox-items/changes";
import { clearInboxWakeReasons } from "@/chat/inbox-snoozes/store";
import { serveOperation, type OperationServices } from "@/api/operation";
import { INBOX_ITEM_ERROR_STATUS, inboxItemOperations } from "./operations";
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

/** Where the API mounts these routes. */
export const INBOX_ITEMS_API_PATH = "/api/inbox-items";

/** Create the authenticated Inbox routes. */
export function createInboxItemRoutes(
  services: OperationServices & { delivery: InboxItemDelivery },
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  for (const operation of inboxItemOperations) {
    serveOperation(app, INBOX_ITEMS_API_PATH, operation, services);
  }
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
        // The viewer acted on the item, so it no longer says why it woke.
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
