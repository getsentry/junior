import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  participantSettingFields,
  updateConversationParticipantBodySchema,
  updateConversationParticipantResponseSchema,
} from "../schema/participant";
import { updateConversationParticipant } from "../participant";
import { conversationIdInput } from "./inputs";

/** Change the viewer's subscription, pin, auto-archive, or read position. */
export const updateConversationParticipantOperation = defineOperation({
  name: "updateConversationParticipant",
  description:
    "Change your own settings in a conversation: your subscription, your pin, your auto-archive choice, or your read position. Set only the fields to change. It never changes another person. The changes apply in the order subscription, pin, auto-archive, read position. The first one that fails stops the request, and the ones before it stay. Returns the fields that changed.",
  input:
    updateConversationParticipantBodySchema.safeExtend(conversationIdInput),
  output: updateConversationParticipantResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    updateConversationParticipant(services.app, viewer, conversationId, body),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/participants/me",
  },
  mcp: {
    title: "Update conversation participant",
    scope: "conversations:manage",
    input: {
      // MCP clients can mark every message read without reading a seq.
      schema: z
        .object({
          ...participantSettingFields,
          ...conversationIdInput,
          markAllRead: z
            .literal(true)
            .optional()
            .describe(
              "true marks every message read. Use it instead of lastReadSeq.",
            ),
        })
        .strict()
        .refine(
          (input) => !(input.markAllRead && input.lastReadSeq !== undefined),
          { message: "Set markAllRead or lastReadSeq, not both." },
        ),
      // The store cuts a value past the last event to the last event.
      toInput: ({ markAllRead, ...input }) =>
        markAllRead
          ? { ...input, lastReadSeq: Number.MAX_SAFE_INTEGER }
          : input,
    },
  },
});
