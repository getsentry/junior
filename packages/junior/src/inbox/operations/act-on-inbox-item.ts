import { throwApiError } from "@/api/http";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import { inboxItemReaderForUser } from "@/inbox/access";
import {
  actOnInboxItem,
  INBOX_ITEM_ERROR_STATUS,
  InboxItemActionError,
} from "@/inbox/actions";
import { inboxItemActInputSchema, inboxItemSchema } from "@/inbox/schema";
import { clearInboxWakeReasons } from "@/inbox/snoozes/store";
import { inboxItemPayloads } from "../payload";

export const actOnInboxItemOperation = defineOperation({
  name: "actOnInboxItem",
  description:
    "Answer, take, dismiss, or finish one inbox item, and get the item back.",
  input: inboxItemActInputSchema,
  output: inboxItemSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { action, answer, id, kindAction }, { app }) => {
    try {
      const item = await actOnInboxItem(app, {
        action,
        delivery: {
          show: createInboxItemShow(app, () => app.slackAdapter()),
        },
        id,
        user: viewer,
        ...(answer ? { answer: { ...answer, requestId: id } } : undefined),
        ...(kindAction ? { kindAction } : undefined),
      });
      await clearInboxWakeReasons(app.sql.db(), {
        inboxItemIds: [id],
        userId: viewer.id,
      });
      const [payload] = await inboxItemPayloads(
        app,
        [item],
        viewer,
        inboxItemReaderForUser(viewer),
      );
      return payload!;
    } catch (error) {
      if (error instanceof InboxItemActionError) {
        throwApiError(
          INBOX_ITEM_ERROR_STATUS[error.code],
          error.message,
          error,
        );
      }
      throw error;
    }
  },
  api: { method: "POST", path: "/api/inbox-items/:id/actions" },
});
