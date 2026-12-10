import { defineOperation, readAnnotations } from "@/api/operation";
import { setSentryUser } from "@/chat/logging";
import {
  conversationCatchUpBodySchema,
  conversationCatchUpSchema,
} from "../schema/catch-up";
import { catchUpOnConversation } from "../catch-up";
import { conversationIdInput } from "./inputs";

/** Summarize a range of one Conversation for the viewer. */
export const catchUpOnConversationOperation = defineOperation({
  name: "catchUpOnConversation",
  description:
    "Summarize what happened in a range of a conversation that you can read.",
  input: conversationCatchUpBodySchema.extend(conversationIdInput),
  output: conversationCatchUpSchema,
  annotations: { ...readAnnotations, idempotentHint: false },
  run: (viewer, { conversationId, ...range }, services) => {
    // Count catch-up readers in Sentry.
    setSentryUser({ id: viewer.id });
    return catchUpOnConversation(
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
