import * as z from "zod";
import {
  mcpAcceptedMessageSchema,
  mcpThreadIdSchema,
} from "@/threads/operations/mcp-thread";

export const threadIdInput = { threadId: mcpThreadIdSchema };

export const threadIdOnly = z.object(threadIdInput);

export const MESSAGE_BODY_LIMIT = 262_144;

export const sentThreadMessageSchema = z
  .object(mcpAcceptedMessageSchema)
  .strict();
