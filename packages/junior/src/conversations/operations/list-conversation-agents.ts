import { defineOperation, readAnnotations } from "@/api/operation";
import { conversationChildAgentsReportSchema } from "@/api/schema/child-agent";
import { requireConversationChildAgents } from "../child-agents";
import { conversationIdOnly } from "./inputs";

/** List the child agents of one Conversation. */
export const listConversationAgentsOperation = defineOperation({
  name: "listConversationAgents",
  description: "List the child agents of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationChildAgentsReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationChildAgents(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/agents" },
});
