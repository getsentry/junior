import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { findRelatedThreads } from "./find";

const RELATED_THREADS_REGISTRATION_NAME = "related-conversations";

export function relatedThreadsRegistration(
  app: Pick<
    AppContext,
    "coreRegistrations" | "config" | "plugins" | "sql" | "state" | "stores"
  >,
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
