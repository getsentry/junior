import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { inboxItemParamsSchema, inboxItemSchema } from "@/inbox/schema";
import { inboxItemReaderForUser } from "@/inbox/access";
import { inboxItemPayloads } from "../payload";
import { mcpInboxItem, mcpInboxItemSchema } from "./mcp-inbox-item";
import { viewerInboxItem } from "./viewer-inbox-item";

export const getInboxItemOperation = defineOperation({
  name: "getInboxItem",
  description: "Get one inbox item, open or closed.",
  input: inboxItemParamsSchema,
  output: inboxItemSchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, { app }) => {
    const item = await viewerInboxItem(app, viewer, id);
    const [payload] = await inboxItemPayloads(
      app,
      [item],
      viewer,
      inboxItemReaderForUser(viewer),
    );
    return payload!;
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
