import * as z from "zod";
import { mcpConversationIdSchema } from "@/api/mcp/conversation";

// The route param, which MCP takes as an input field.
export const conversationIdInput = { conversationId: mcpConversationIdSchema };

// A read takes only the route param. It ignores other query fields.
export const conversationIdOnly = z.object(conversationIdInput);

// Files go to attachment storage first, so a Message body holds only text
// and upload ids.
export const MESSAGE_BODY_LIMIT = 262_144;
