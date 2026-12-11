import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { cancelThreadWatchForViewer } from "../watches";
import { threadIdInput } from "./inputs";

/** Stop one Watch of a Conversation. */
export const cancelThreadWatchOperation = defineOperation({
  name: "cancelConversationWatch",
  description: "Stop one watch of one of your conversations.",
  input: z.object({ ...threadIdInput, watchId: z.string().min(1) }).strict(),
  output: z.object({}).strict(),
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { conversationId, watchId }, services) => {
    await cancelThreadWatchForViewer(
      services.app,
      viewer,
      conversationId,
      watchId,
    );
    return {};
  },
  api: {
    method: "DELETE",
    path: "/api/conversations/:conversationId/watches/:watchId",
    status: 204,
  },
});
