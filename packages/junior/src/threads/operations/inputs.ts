import * as z from "zod";
import { mcpThreadIdSchema } from "@/api/mcp/thread";

export const threadIdInput = { threadId: mcpThreadIdSchema };

export const threadIdOnly = z.object(threadIdInput);

export const MESSAGE_BODY_LIMIT = 262_144;
