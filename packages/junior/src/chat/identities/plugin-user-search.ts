import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  pluginProviderAccountSchema,
  type PluginEgress,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { mapBounded } from "@/fan-out";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";

const searchResultSchema = z.array(pluginProviderAccountSchema);

export interface ProviderAccounts {
  provider: string;
  accounts: PluginProviderAccount[];
}

export function getUserSearchProviders(
  app: Pick<PluginsContext, "plugins">,
): string[] {
  return app.plugins
    .filter((plugin) => Boolean(plugin.hooks?.searchUsers))
    .map((plugin) => plugin.manifest.name);
}

export async function searchPluginUsers(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: {
    egress: PluginEgress;
    providers: string[];
    query: string;
  },
): Promise<ProviderAccounts[]> {
  const searches = app.plugins.flatMap((plugin) => {
    const search = plugin.hooks?.searchUsers;
    return search && input.providers.includes(plugin.manifest.name)
      ? [{ plugin, search }]
      : [];
  });
  return await mapBounded(searches, async ({ plugin, search }) => {
    const context = basePluginContext(app, plugin);
    const provider = plugin.manifest.name;
    try {
      const result = searchResultSchema.safeParse(
        await search({ ...context, egress: input.egress, query: input.query }),
      );
      if (result.success) return { provider, accounts: result.data };
      context.log.warn("plugin.search_users.invalid_result", { provider });
    } catch (error) {
      context.log.warn("plugin.search_users.failed", {
        provider,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
    return { provider, accounts: [] };
  });
}
