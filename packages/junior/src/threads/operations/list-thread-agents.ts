import { defineOperation, readAnnotations } from "@/api/operation";
import { threadChildAgentsReportSchema } from "@/api/schema/child-agent";
import { requireThreadChildAgents } from "../child-agents";
import { threadIdOnly } from "./inputs";

/** List the child agents of one Conversation. */
export const listThreadAgentsOperation = defineOperation({
  name: "listThreadAgents",
  description: "List the child agents of a conversation that you can read.",
  input: threadIdOnly,
  output: threadChildAgentsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { threadId: conversationId }, services) =>
    requireThreadChildAgents(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/threads/:threadId/agents" },
});
