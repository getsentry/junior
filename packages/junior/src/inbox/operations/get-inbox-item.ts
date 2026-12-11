import * as z from "zod";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import { inboxItemParamsSchema, inboxItemSchema } from "@/inbox/schema";
import { inboxItemReaderForUser } from "@/inbox/access";
import { InboxItemActionError, readInboxItemForUser } from "@/inbox/actions";
import { inboxItemPayloads } from "../payload";
import { INBOX_ITEM_ERROR_STATUS } from "@/inbox/actions";
import { mcpInboxItem, mcpInboxItemSchema } from "./mcp-inbox-item";

/** Get one Inbox item, open or closed. */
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
      toOutput: (item, { app }, viewer) => ({
        item: mcpInboxItem(app, item, viewer),
      }),
    },
  },
});
