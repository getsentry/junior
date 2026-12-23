import { defineOperation, writeAnnotations } from "@/operations/operation";
import {
  continueThreadInSlackBodySchema,
  continueThreadInSlackResponseSchema,
} from "../schema/continue-in-slack";
import { continueThreadInSlackForViewer } from "../continue-in-slack";
import { threadIdInput } from "./inputs";

export const continueThreadInSlackOperation = defineOperation({
  name: "continueThreadInSlack",
  description:
    "Continue one of your dashboard conversations in Slack. Returns where the conversation continues.",
  input: continueThreadInSlackBodySchema.extend(threadIdInput),
  output: continueThreadInSlackResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { threadId, ...body }, services) =>
    continueThreadInSlackForViewer(services.app, viewer, threadId, body),
  api: {
    method: "POST",
    path: "/api/threads/:threadId/continue-in-slack",
  },
});
