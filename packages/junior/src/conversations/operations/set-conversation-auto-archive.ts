import { defineOperation, writeAnnotations } from "@/api/operation";
import { conversationAutoArchiveSchema } from "../schema/archive";
import { setConversationAutoArchive } from "../auto-archive";
import { conversationIdInput } from "./inputs";

/** Override the viewer's auto-archive default for one Conversation. */
export const setConversationAutoArchiveOperation = defineOperation({
  name: "setConversationAutoArchive",
  description:
    "Turn auto-archive on or off for one of your conversations. This overrides your default for that conversation only.",
  input: conversationAutoArchiveSchema.extend(conversationIdInput),
  output: conversationAutoArchiveSchema,
  annotations: writeAnnotations,
  run: (viewer, { autoArchive, conversationId }, services) =>
    setConversationAutoArchive(
      services.app,
      viewer,
      conversationId,
      autoArchive,
    ),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/auto-archive",
  },
  mcp: {
    title: "Set conversation auto-archive",
    scope: "conversations:manage",
  },
});
