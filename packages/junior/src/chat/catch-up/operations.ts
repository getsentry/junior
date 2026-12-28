import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
} from "@/operations/operation";
import { setSentryUser } from "@/chat/logging";
import {
  threadCatchUpBodySchema,
  threadCatchUpSchema,
} from "@/chat/catch-up/schema";
import { catchUpOnThread } from "@/chat/catch-up/thread";
import { threadIdInput } from "@/threads/operations/inputs";

const catchUpOnThreadOperation = defineOperation({
  name: "catchUpOnThread",
  description:
    "Summarize what happened in a range of a conversation that you can read.",
  input: threadCatchUpBodySchema.extend(threadIdInput),
  output: threadCatchUpSchema,
  annotations: { ...readAnnotations, idempotentHint: false },
  run: (viewer, { threadId, ...range }, services) => {
    setSentryUser({ id: viewer.id });
    return catchUpOnThread(
      services.app,
      viewer,
      threadId,
      range,
      services.app.config.bot.fastModelId,
    );
  },
  api: {
    method: "POST",
    path: "/api/threads/:threadId/catch-up",
  },
});

export const catchUpOperations: readonly SignedInOperation[] = [
  catchUpOnThreadOperation,
];
