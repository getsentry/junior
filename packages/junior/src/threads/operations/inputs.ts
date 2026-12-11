import * as z from "zod";
import { mcpThreadIdSchema } from "@/api/mcp/thread";

// The route param, which MCP takes as an input field.
export const threadIdInput = { conversationId: mcpThreadIdSchema };

// A read takes only the route param. It ignores other query fields.
export const threadIdOnly = z.object(threadIdInput);

// Files go to attachment storage first, so a Message body holds only text
// and upload ids.
export const MESSAGE_BODY_LIMIT = 262_144;
