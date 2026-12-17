import type { AppContext } from "@/app/context-types";
import type { PluginHttpCache } from "@sentry/junior-plugin-api";
import { readThroughHttpCache } from "@/chat/egress/http-cache";

export function createPluginHttpCache(
  app: Pick<AppContext, "state">,
  plugin: string,
): PluginHttpCache {
  return {
    async fetch(input) {
      return await readThroughHttpCache(app, {
        request: new Request(input.url),
        scope: `plugin:${plugin}:${input.scope}`,
        send: input.send,
        staleIfError: false,
        ttlMs: input.ttlMs,
      });
    },
  };
}
