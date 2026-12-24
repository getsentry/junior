import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  pluginProviderAccountSchema,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";

export async function findPluginAccount(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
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
