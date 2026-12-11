import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  threadInviteBodySchema,
  threadInviteResponseSchema,
} from "../schema/participation";
import { inviteToThread } from "../participation";
import { threadIdInput } from "./inputs";

/** Add a person to one Conversation as a Participant. */
export const inviteToThreadOperation = defineOperation({
  name: "inviteToConversation",
  description:
    "Add a person to one of your conversations. `added` is false when they were already in it.",
  input: threadInviteBodySchema.extend(threadIdInput),
  output: threadInviteResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    inviteToThread(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/participants",
  },
});
