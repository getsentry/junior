import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadLeaveResponseSchema } from "../schema/participation";
import { leaveThread } from "../participation";
import { threadIdInput } from "./inputs";

/** The viewer leaves a Conversation. Nobody removes another person. */
export const leaveThreadOperation = defineOperation({
  name: "leaveConversation",
  description:
    "Leave one of your conversations. It leaves your feed and clears your pin. In a private conversation you also lose access, and only another participant can invite you back. A public one stays readable, and you can join it again. When nobody else is still in it, it archives the conversation for everyone.",
  input: z.object(threadIdInput).strict(),
  output: threadLeaveResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId }, services) =>
    leaveThread(services.app, viewer, conversationId),
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/participants/me",
  },
  mcp: { title: "Leave conversation", scope: "conversations:manage" },
});
