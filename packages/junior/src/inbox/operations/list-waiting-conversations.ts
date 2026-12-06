import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { inboxItemWaitingConversationsSchema } from "@/inbox/schema";
import { listWaitingConversations } from "@/inbox/waiting";

/** List the Conversations that wait on the viewer. */
export const listWaitingConversationsOperation = defineOperation({
  name: "listWaitingConversations",
  description: "List the conversations that wait for you.",
  input: z.object({}),
  output: inboxItemWaitingConversationsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    conversations: await listWaitingConversations(app.sql.db(), viewer.id),
  }),
  api: { method: "GET", path: "/api/inbox-items/waiting-conversations" },
});
