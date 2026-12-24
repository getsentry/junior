import { defineOperation, readAnnotations } from "@/operations/operation";
import { threadChildAgentsReportSchema } from "@/threads/schema/child-agents";
import { requireThreadChildAgents } from "../child-agents";
import { threadIdOnly } from "./inputs";

export const listThreadAgentsOperation = defineOperation({
  name: "listThreadAgents",
  description: "List the child agents of a conversation that you can read.",
  input: threadIdOnly,
  output: threadChildAgentsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId }, services) =>
    requireThreadChildAgents(services.app, threadId, { viewer }),
  api: { method: "GET", path: "/api/threads/:threadId/agents" },
});
