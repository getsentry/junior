import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { findRelatedConversations } from "./find";

/** The registration name of this core feature. */
export const RELATED_CONVERSATIONS_REGISTRATION_NAME = "related-conversations";

/**
 * Core feature that adds open Conversations about the same work to a
 * person's first request in a root Conversation. When it fails, the Turn
 * runs without this context.
 */
export const relatedConversationsRegistration: PluginRegistration = {
  manifest: {
    name: RELATED_CONVERSATIONS_REGISTRATION_NAME,
    displayName: "Related conversations",
    description: "Open conversations about the same work as a new request",
  },
  hooks: {
    userPrompt: findRelatedConversations,
  },
};
