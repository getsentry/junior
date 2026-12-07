import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { conversationJoinResponseSchema } from "../schema/participation";
import { joinConversation } from "../participation";
import { conversationIdInput } from "./inputs";

/** The viewer joins a Conversation. Nobody adds another person this way. */
export const joinConversationOperation = defineOperation({
  name: "joinConversation",
  description:
    "Join a public conversation, or join again one that you left. It puts the conversation in your feed, and you can send messages to it. Only an invite adds you back to a private conversation that you left. Your next mention of the bot in a conversation also joins you.",
  input: z.object(conversationIdInput).strict(),
  output: conversationJoinResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId }, services) =>
    joinConversation(services.app, viewer, conversationId),
  api: {
    method: "PUT",
    path: "/api/conversations/:conversationId/participants/me",
  },
  mcp: { title: "Join conversation", scope: "conversations:manage" },
});
