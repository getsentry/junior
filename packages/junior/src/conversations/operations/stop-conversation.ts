import * as z from "zod";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { stopConversationTurnResponseSchema } from "../schema/stop";
import { stopConversationTurnForViewer } from "../viewer-stop";
import { conversationIdInput } from "./inputs";

/** Stop the running Turn and every child agent below it. */
export const stopConversationOperation = defineOperation({
  name: "stopConversation",
  description:
    "Stop one of your conversations: its running turn and every child agent below it. Until you send the conversation a message, watch events of it and its child agents are saved to the conversation but start no turn. Messages that wait for the turn are dropped. It starts no new work.",
  input: z.object(conversationIdInput).strict(),
  output: stopConversationTurnResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId }, services) =>
    stopConversationTurnForViewer(
      services.app,
      viewer,
      conversationId,
      services,
    ),
  api: { method: "POST", path: "/api/conversations/:conversationId/stop" },
  mcp: { title: "Stop conversation", scope: "conversations:manage" },
});
