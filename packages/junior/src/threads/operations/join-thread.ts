import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadJoinResponseSchema } from "../schema/participation";
import { joinThread } from "../participation";
import { threadIdInput } from "./inputs";

/** The viewer joins a Conversation. Nobody adds another person this way. */
export const joinThreadOperation = defineOperation({
  name: "joinConversation",
  description:
    "Join a public conversation, or join again one that you left. It puts the conversation in your feed, and you can send messages to it. Only an invite adds you back to a private conversation that you left. Your next mention of the bot in a conversation also joins you.",
  input: z.object(threadIdInput).strict(),
  output: threadJoinResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId }, services) =>
    joinThread(services.app, viewer, conversationId),
  api: {
    method: "PUT",
    path: "/api/conversations/:conversationId/participants/me",
  },
  mcp: { title: "Join conversation", scope: "conversations:manage" },
});
