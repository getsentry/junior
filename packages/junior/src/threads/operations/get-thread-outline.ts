import { defineOperation, readAnnotations } from "@/api/operation";
import { threadOutlineSchema } from "../schema/outline";
import { throwApiError } from "@/api/http";
import { readThreadOutline } from "../outline";
import { threadIdOnly } from "./inputs";

/** Read the outline of one Conversation. */
export const getThreadOutlineOperation = defineOperation({
  name: "getThreadOutline",
  description: "Read the outline of a conversation that you can read.",
  input: threadIdOnly,
  output: threadOutlineSchema,
  annotations: readAnnotations,
  run: async (viewer, { threadId: conversationId }, services) => {
    const outline = await readThreadOutline(services.app, conversationId, {
      viewer,
    });
    if (!outline) throwApiError(404, "Conversation not found.");
    return outline;
  },
  api: { method: "GET", path: "/api/threads/:threadId/outline" },
});
