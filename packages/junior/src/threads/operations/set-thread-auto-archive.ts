import { defineOperation, writeAnnotations } from "@/api/operation";
import { threadAutoArchiveSchema } from "../schema/archive";
import { setThreadAutoArchive } from "../auto-archive";
import { threadIdInput } from "./inputs";

/** Override the viewer's auto-archive default for one Conversation. */
export const setThreadAutoArchiveOperation = defineOperation({
  name: "setThreadAutoArchive",
  description:
    "Turn auto-archive on or off for one of your conversations. This overrides your default for that conversation only.",
  input: threadAutoArchiveSchema.extend(threadIdInput),
  output: threadAutoArchiveSchema,
  annotations: writeAnnotations,
  run: (viewer, { autoArchive, threadId: conversationId }, services) =>
    setThreadAutoArchive(services.app, viewer, conversationId, autoArchive),
  api: {
    method: "PATCH",
    path: "/api/threads/:threadId/auto-archive",
  },
  mcp: {
    title: "Set conversation auto-archive",
    scope: "conversations:manage",
  },
});
