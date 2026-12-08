import { defineOperation, readAnnotations } from "@/api/operation";
import { conversationWatchesReportSchema } from "@/api/schema/watch";
import { requireConversationWatches } from "../watches";
import { conversationIdOnly } from "./inputs";

/** List the active Watches of one Conversation. */
export const listConversationWatchesOperation = defineOperation({
  name: "listConversationWatches",
  description:
    "List the active watches of a conversation that you can read and of its child agents.",
  input: conversationIdOnly,
  output: conversationWatchesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireConversationWatches(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/watches" },
});
