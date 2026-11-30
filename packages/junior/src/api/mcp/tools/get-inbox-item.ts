import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  readInboxItemForUser,
  InboxItemActionError,
} from "@/chat/inbox-items/actions";
import { resolveInboxItemSubjects } from "@/api/inbox-items/resolve-subjects";
import { readViewerInboxSnoozes } from "@/chat/inbox-snoozes/store";
import { mcpInboxItem, mcpInboxItemSchema } from "../inbox-item";
import {
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/** Register `getInboxItem`, which reads one Inbox item in any status. */
export function registerGetInboxItemTool(
  server: McpServer,
  { app, user }: McpToolContext,
): void {
  server.registerTool(
    "getInboxItem",
    {
      title: "Get inbox item",
      description: "Get one inbox item, open or closed.",
      inputSchema: {
        id: z.string().min(1).describe("Inbox item id from searchInboxItems."),
      },
      outputSchema: { item: mcpInboxItemSchema },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ id }) => {
      try {
        const item = await readInboxItemForUser(app, user, id);
        const [cards, { snoozed }] = await Promise.all([
          resolveInboxItemSubjects(app, user, [item]),
          readViewerInboxSnoozes(app.sql.db(), {
            inboxItemIds: [item.id],
            userId: user.id,
          }),
        ]);
        return mcpToolResult({
          item: mcpInboxItem(app, item, user.id, cards, snoozed),
        });
      } catch (error) {
        if (error instanceof InboxItemActionError) {
          return mcpToolError(error.message);
        }
        throw error;
      }
    },
  );
}
