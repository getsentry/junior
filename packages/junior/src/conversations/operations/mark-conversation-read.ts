import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { conversationReadPositionSchema } from "../schema/read-position";
import { reportConversationRead } from "../read-position";
import { conversationIdInput } from "./inputs";

/** Move the viewer's read position in one Conversation forward. */
export const markConversationReadOperation = defineOperation({
  name: "markConversationRead",
  description:
    "Mark a conversation that you can read as read for you. The read position only moves forward.",
  input: conversationReadPositionSchema.extend(conversationIdInput),
  output: conversationReadPositionSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    reportConversationRead(services.app, viewer, conversationId, body),
  api: {
    method: "PUT",
    path: "/api/conversations/:conversationId/read-position",
  },
  mcp: {
    title: "Mark conversation read",
    scope: "conversations:manage",
    input: {
      schema: z
        .object({
          ...conversationIdInput,
          lastReadSeq: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe(
              "`seq` of the last message read, from listConversationMessages or getConversation. Omit it to mark every message read.",
            ),
        })
        .strict(),
      // The store cuts a value past the last event to the last event.
      toInput: ({ conversationId, lastReadSeq }) => ({
        conversationId,
        lastReadSeq: lastReadSeq ?? Number.MAX_SAFE_INTEGER,
      }),
    },
  },
});
