import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { findRelatedConversations } from "./find";

/** The registration name of this core feature. */
export const RELATED_CONVERSATIONS_REGISTRATION_NAME = "related-conversations";

/**
 * Core feature that adds open Conversations about the same work to a
 * person's first request in a root Conversation. When it fails, the Turn
 * runs without this context.
 */
export function relatedConversationsRegistration(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
): PluginRegistration {
  return {
    manifest: {
      name: RELATED_CONVERSATIONS_REGISTRATION_NAME,
      displayName: "Related conversations",
      description: "Open conversations about the same work as a new request",
    },
    hooks: {
      userPrompt: (ctx) => findRelatedConversations(app, ctx),
    },
  };
}
