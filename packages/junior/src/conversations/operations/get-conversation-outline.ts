import { defineOperation, readAnnotations } from "@/api/operation";
import { conversationOutlineSchema } from "../schema/outline";
import { throwApiError } from "@/api/http";
import { readConversationOutline } from "../outline";
import { conversationIdOnly } from "./inputs";

/** Read the outline of one Conversation. */
export const getConversationOutlineOperation = defineOperation({
  name: "getConversationOutline",
  description: "Read the outline of a conversation that you can read.",
  input: conversationIdOnly,
  output: conversationOutlineSchema,
  annotations: readAnnotations,
  run: async (viewer, { conversationId }, services) => {
    const outline = await readConversationOutline(
      services.app,
      conversationId,
      { viewer },
    );
    if (!outline) throwApiError(404, "Conversation not found.");
    return outline;
  },
  api: { method: "GET", path: "/api/conversations/:conversationId/outline" },
});
