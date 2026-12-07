import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  conversationInviteBodySchema,
  conversationInviteResponseSchema,
} from "../schema/participation";
import { inviteToConversation } from "../participation";
import { conversationIdInput } from "./inputs";

/** Add a person to one Conversation as a Participant. */
export const inviteToConversationOperation = defineOperation({
  name: "inviteToConversation",
  description:
    "Add a person to one of your conversations. `added` is false when they were already in it.",
  input: conversationInviteBodySchema.extend(conversationIdInput),
  output: conversationInviteResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    inviteToConversation(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/participants",
  },
});
