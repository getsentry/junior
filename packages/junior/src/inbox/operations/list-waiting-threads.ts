import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { inboxItemWaitingThreadsSchema } from "@/inbox/schema";
import { listWaitingThreads } from "@/inbox/waiting";

/** List the Conversations that wait on the viewer. */
export const listWaitingThreadsOperation = defineOperation({
  name: "listWaitingConversations",
  description: "List the conversations that wait for you.",
  input: z.object({}),
  output: inboxItemWaitingThreadsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    conversations: await listWaitingThreads(app.sql.db(), viewer.id),
  }),
  api: { method: "GET", path: "/api/inbox-items/waiting-conversations" },
});
