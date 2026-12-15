import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadLeaveResponseSchema } from "../schema/participation";
import { leaveThread } from "../participation";
import { agentParticipation } from "./agent-tool";
import { threadIdInput } from "./inputs";

/** The viewer leaves a Thread. Nobody removes another person. */
export const leaveThreadOperation = defineOperation({
  name: "leaveThread",
  description:
    "Leave one of your conversations. It leaves your feed and clears your pin. In a private conversation you also lose access, and only another participant can invite you back. A public one stays readable, and you can join it again. When nobody else is still in it, it archives the conversation for everyone.",
  input: z.object(threadIdInput).strict(),
  output: threadLeaveResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { threadId: conversationId }, services) =>
    leaveThread(services.app, viewer, conversationId),
  api: {
    method: "DELETE",
    path: "/api/threads/:threadId/participants/me",
  },
  mcp: { title: "Leave conversation", scope: "conversations:manage" },
  agent: {
    ...agentParticipation,
    description:
      "Leave a conversation for the current user. It leaves their feed and clears their pin. In a private conversation they also lose access, and only another participant can invite them back. When nobody else is still in it, it archives the conversation for everyone. Their next mention there joins them again.",
  },
});
