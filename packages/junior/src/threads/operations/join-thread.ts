import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadJoinResponseSchema } from "../schema/participation";
import { joinThread } from "../participation";
import { agentParticipation } from "./agent-tool";
import { threadIdInput } from "./inputs";

/** The viewer joins a Thread. Nobody adds another person this way. */
export const joinThreadOperation = defineOperation({
  name: "joinThread",
  description:
    "Join a public conversation, or join again one that you left. It puts the conversation in your feed, and you can send messages to it. Only an invite adds you back to a private conversation that you left. Your next mention of the bot in a conversation also joins you.",
  input: z.object(threadIdInput).strict(),
  output: threadJoinResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { threadId: conversationId }, services) =>
    joinThread(services.app, viewer, conversationId),
  api: {
    method: "PUT",
    path: "/api/threads/:threadId/participants/me",
  },
  mcp: { title: "Join conversation", scope: "conversations:manage" },
  agent: {
    ...agentParticipation,
    description:
      "Join a conversation for the current user. It puts the conversation back in their feed. Only an invite adds them back to a private conversation that they left.",
  },
});
