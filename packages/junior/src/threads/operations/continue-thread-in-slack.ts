import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  continueThreadInSlackBodySchema,
  continueThreadInSlackResponseSchema,
} from "../schema/continue-in-slack";
import { continueThreadInSlackForViewer } from "../continue-in-slack";
import { threadIdInput } from "./inputs";

/** Move one dashboard Conversation to a Slack thread. */
export const continueThreadInSlackOperation = defineOperation({
  name: "continueConversationInSlack",
  description:
    "Continue one of your dashboard conversations in Slack. Returns where the conversation continues.",
  input: continueThreadInSlackBodySchema.extend(threadIdInput),
  output: continueThreadInSlackResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...body }, services) =>
    continueThreadInSlackForViewer(services.app, viewer, conversationId, body),
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/continue-in-slack",
  },
});
