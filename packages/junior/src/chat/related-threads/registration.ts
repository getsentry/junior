import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { findRelatedThreads } from "./find";

const RELATED_THREADS_REGISTRATION_NAME = "related-conversations";

export function relatedThreadsRegistration(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
): PluginRegistration {
  return {
    manifest: {
      name: RELATED_THREADS_REGISTRATION_NAME,
      displayName: "Related conversations",
      description: "Open conversations about the same work as a new request",
    },
    hooks: {
      userPrompt: (ctx) => findRelatedThreads(app, ctx),
    },
  };
}
