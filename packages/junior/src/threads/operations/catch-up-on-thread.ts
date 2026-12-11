import { defineOperation, readAnnotations } from "@/api/operation";
import { setSentryUser } from "@/chat/logging";
import {
  threadCatchUpBodySchema,
  threadCatchUpSchema,
} from "../schema/catch-up";
import { catchUpOnThread } from "../catch-up";
import { threadIdInput } from "./inputs";

/** Summarize a range of one Conversation for the viewer. */
export const catchUpOnThreadOperation = defineOperation({
  name: "catchUpOnConversation",
  description:
    "Summarize what happened in a range of a conversation that you can read.",
  input: threadCatchUpBodySchema.extend(threadIdInput),
  output: threadCatchUpSchema,
  annotations: { ...readAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...range }, services) => {
    // Count catch-up readers in Sentry.
    setSentryUser({ id: viewer.id });
    return catchUpOnThread(
      services.app,
      viewer,
      conversationId,
      range,
      services.app.config.bot.fastModelId,
    );
  },
  api: {
    method: "POST",
    path: "/api/conversations/:conversationId/catch-up",
  },
});
