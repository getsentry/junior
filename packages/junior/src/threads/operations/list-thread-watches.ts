import { defineOperation, readAnnotations } from "@/api/operation";
import { threadWatchesReportSchema } from "@/api/schema/watch";
import { requireThreadWatches } from "../watches";
import { threadIdOnly } from "./inputs";

/** List the active Watches of one Conversation. */
export const listThreadWatchesOperation = defineOperation({
  name: "listConversationWatches",
  description:
    "List the active watches of a conversation that you can read and of its child agents.",
  input: threadIdOnly,
  output: threadWatchesReportSchema,
  annotations: readAnnotations,
  run: (viewer, { conversationId }, services) =>
    requireThreadWatches(services.app, conversationId, { viewer }),
  api: { method: "GET", path: "/api/conversations/:conversationId/watches" },
});
