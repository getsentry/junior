import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadReadPositionSchema } from "../schema/read-position";
import { reportThreadRead } from "../read-position";
import { threadIdInput } from "./inputs";

/** Move the viewer's read position in one Conversation forward. */
export const markThreadReadOperation = defineOperation({
  name: "markThreadRead",
  description:
    "Mark a conversation that you can read as read for you. The read position only moves forward.",
  input: threadReadPositionSchema.extend(threadIdInput),
  output: threadReadPositionSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId: conversationId, ...body }, services) =>
    reportThreadRead(services.app, viewer, conversationId, body),
  api: {
    method: "PUT",
    path: "/api/threads/:threadId/read-position",
  },
  mcp: {
    title: "Mark conversation read",
    scope: "conversations:manage",
    input: {
      schema: z
        .object({
          ...threadIdInput,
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
      toInput: ({ threadId: conversationId, lastReadSeq }) => ({
        threadId: conversationId,
        lastReadSeq: lastReadSeq ?? Number.MAX_SAFE_INTEGER,
      }),
    },
  },
});
