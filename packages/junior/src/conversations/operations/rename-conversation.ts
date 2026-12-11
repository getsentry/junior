import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  renameConversationBodySchema,
  renameConversationResponseSchema,
} from "../schema/title";
import { renameConversation } from "../rename";
import { conversationIdInput } from "./inputs";

/** Rename one Conversation for everyone in it. */
export const renameConversationOperation = defineOperation({
  name: "renameConversation",
  description:
    "Rename one of your conversations for everyone in it. Later turns keep the new title. The Slack thread does not change. Returns the stored title.",
  input: renameConversationBodySchema.extend(conversationIdInput),
  output: renameConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    renameConversation(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/title" },
  mcp: { title: "Rename conversation", scope: "conversations:manage" },
});
