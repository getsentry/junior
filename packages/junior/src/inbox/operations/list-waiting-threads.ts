import * as z from "zod";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { inboxItemWaitingThreadsSchema } from "@/inbox/schema";
import { listWaitingThreads } from "@/inbox-items/waiting";

export const listWaitingThreadsOperation = defineOperation({
  name: "listWaitingThreads",
  description: "List the conversations that wait for you.",
  input: z.object({}),
  output: inboxItemWaitingThreadsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    threads: await listWaitingThreads(app.sql.db(), viewer.id),
  }),
  api: { method: "GET", path: "/api/inbox-items/waiting-threads" },
});
