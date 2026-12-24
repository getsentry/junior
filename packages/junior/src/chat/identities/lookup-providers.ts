import type { PluginsContext } from "@/chat/plugins/context";
import { getOAuthAccountProviders } from "@/chat/plugins/credential-hooks";
import { getUserSearchProviders } from "@/chat/identities/plugin-user-search";

export function userLookupIdentityProviders(
  app: Pick<PluginsContext, "plugins">,
): [string, ...string[]] {
  const plugins = new Set([
    ...getOAuthAccountProviders(app),
    ...getUserSearchProviders(app),
  ]);
  plugins.delete("slack");
  return ["slack", ...plugins];
}
