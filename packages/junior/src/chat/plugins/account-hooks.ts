import type { AppContext } from "@/app/context-types";
import {
  pluginProviderAccountSchema,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import { basePluginContext } from "@/chat/plugins/hook-context";

export async function findPluginAccount(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  provider: string,
  handle: string,
): Promise<PluginProviderAccount | undefined> {
  const plugin = app.plugins.find(({ manifest }) => manifest.name === provider);
  const account = await plugin?.hooks?.findAccount?.({
    ...basePluginContext(app, plugin),
    handle,
  });
  return account ? pluginProviderAccountSchema.parse(account) : undefined;
}
