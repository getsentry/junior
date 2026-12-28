import type { AppContext } from "@/app/context-types";
import {
  defineOperation,
  type OperationServices,
  type SignedInOperation,
  writeAnnotations,
} from "@/operations/operation";
import {
  continueThreadInSlackBodySchema,
  continueThreadInSlackResponseSchema,
} from "@/chat/slack/schema/continue-in-slack";
import { continueThreadInSlackForViewer } from "@/chat/slack/continue-in-slack-viewer";
import { threadIdInput } from "@/threads/operations/inputs";

const continueThreadInSlackOperation = defineOperation({
  name: "continueThreadInSlack",
  description:
    "Continue one of your dashboard conversations in Slack. Returns where the conversation continues.",
  input: continueThreadInSlackBodySchema.extend(threadIdInput),
  output: continueThreadInSlackResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (
    viewer,
    { threadId, ...body },
    services: OperationServices<AppContext>,
  ) => continueThreadInSlackForViewer(services.app, viewer, threadId, body),
  api: {
    method: "POST",
    path: "/api/threads/:threadId/continue-in-slack",
  },
});

export const slackOperations: readonly SignedInOperation[] = [
  continueThreadInSlackOperation,
];
