import * as z from "zod";
import { throwApiError } from "@/operations/http";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { inboxItemParamsSchema, inboxItemSchema } from "@/inbox/schema";
import { inboxItemReaderForUser } from "@/inbox-items/access";
import { readInboxItemForUser } from "@/inbox/actions";
import { InboxItemActionError } from "@/inbox-items/action-error";
import { inboxItemPayloads } from "../payload";
import { INBOX_ITEM_ERROR_STATUS } from "@/inbox-items/action-error";
import { mcpInboxItem, mcpInboxItemSchema } from "./mcp-inbox-item";

export const getInboxItemOperation = defineOperation({
  name: "getInboxItem",
  description: "Get one inbox item, open or closed.",
  input: inboxItemParamsSchema,
  output: inboxItemSchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, { app }) => {
    try {
      const item = await readInboxItemForUser(app, viewer, id);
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
  api: { method: "GET", path: "/api/inbox-items/:id" },
  mcp: {
    title: "Get inbox item",
    scope: "inbox_items:read",
    output: {
      schema: z.object({ item: mcpInboxItemSchema }).strict(),
      toOutput: (item, { app }) => ({
        item: mcpInboxItem(app, item),
      }),
    },
  },
});
