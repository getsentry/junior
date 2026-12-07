import type { AppContext } from "@/app/context-types";
import {
  pluginProviderAccountSchema,
  type PluginEgress,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { mapBounded } from "@/core/fan-out";
import { basePluginContext } from "@/chat/plugins/hook-context";

const searchResultSchema = z.array(pluginProviderAccountSchema);

/** Accounts that one provider's search returned. */
export interface ProviderAccounts {
  provider: string;
  accounts: PluginProviderAccount[];
}

/** Return providers whose plugin can search its accounts for a person. */
export function getUserSearchProviders(
  app: Pick<AppContext, "plugins">,
): string[] {
  return app.plugins
    .filter((plugin) => Boolean(plugin.hooks?.searchUsers))
    .map((plugin) => plugin.manifest.name);
}

/**
 * Ask each listed provider's plugin for the accounts that match a query. A
 * search that fails or returns invalid accounts is logged and left out.
 */
export async function searchPluginUsers(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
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
      // One provider's search must not fail the whole lookup.
      context.log.warn("plugin.search_users.failed", {
        provider,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
    return { provider, accounts: [] };
  });
}
