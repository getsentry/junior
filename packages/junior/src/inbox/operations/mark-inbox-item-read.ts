import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { claimInboxItemPush } from "@/inbox/deliveries";
import { inboxItemParamsSchema } from "@/inbox/schema";
import { viewerInboxItem } from "./viewer-inbox-item";

export const markInboxItemReadOperation = defineOperation({
  name: "markInboxItemRead",
  description:
    "Mark an inbox item as read for you, so that its first push notification is not sent to you later.",
  input: inboxItemParamsSchema,
  output: z.object({}).strict(),
  annotations: writeAnnotations,
  run: async (viewer, { id }, { app }) => {
    const item = await viewerInboxItem(app, viewer, id);
    if (
      item.status === "open" &&
      item.assignees.some((assignee) => assignee.userId === viewer.id)
    ) {
      await claimInboxItemPush(app.sql.db(), {
        itemId: item.id,
        nowMs: Date.now(),
        skipReason: "read",
        userId: viewer.id,
      });
    }
    return {};
  },
  api: { method: "PUT", path: "/api/inbox-items/:id/read" },
});
