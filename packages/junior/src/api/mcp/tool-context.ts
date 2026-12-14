import type { JuniorDatabase } from "@/db/db";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { HTTPException } from "hono/http-exception";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { readThreadAccessFromSql } from "@/threads/access";

export interface McpToolContext {
  app: AppContext;
  attachmentStorage: AttachmentStorage;
  queue: ThreadWorkQueue;
  user: User;
}

export function mcpToolResult<T extends Record<string, unknown>>(
  result: T,
): { content: [{ type: "text"; text: string }]; structuredContent: T } {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

export function mcpToolError(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export function apiToolError(error: unknown): CallToolResult {
  if (error instanceof HTTPException && error.status < 500) {
    return mcpToolError(error.message);
  }
  throw error;
}

export async function isThreadParticipant(
  db: JuniorDatabase,
  user: User,
  conversationId: string,
): Promise<boolean> {
  const access = await readThreadAccessFromSql(db, [conversationId], user);
  return access.get(conversationId)?.isParticipant ?? false;
}
