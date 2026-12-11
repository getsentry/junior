import { defineOperation, writeAnnotations } from "@/api/operation";
import { publishThreadResponseSchema } from "../schema/publish";
import { publishThreadForViewer } from "../viewer-publish";
import { threadIdOnly } from "./inputs";

/** Make one private root Conversation and its children public. */
export const publishThreadOperation = defineOperation({
  name: "publishConversation",
  description:
    "Make one of your private conversations public, with its child agents. It leaves its Slack thread for good.",
  input: threadIdOnly,
  output: publishThreadResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId }, services) =>
    publishThreadForViewer(services.app, viewer, conversationId),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/publish",
  },
});
