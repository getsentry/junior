import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  continueConversationInSlackBodySchema,
  continueConversationInSlackResponseSchema,
} from "../schema/continue-in-slack";
import { continueConversationInSlackForViewer } from "../continue-in-slack";
import { conversationIdInput } from "./inputs";

/** Move one dashboard Conversation to a Slack thread. */
export const continueConversationInSlackOperation = defineOperation({
  name: "continueConversationInSlack",
  description:
    "Continue one of your dashboard conversations in Slack. Returns where the conversation continues.",
  input: continueConversationInSlackBodySchema.extend(conversationIdInput),
  output: continueConversationInSlackResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    continueConversationInSlackForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/continue-in-slack",
  },
});
