import type { AppContext } from "@/app/context-types";
import { getOAuthAccountProviders } from "@/chat/plugins/credential-hooks";
import { getUserSearchProviders } from "@/chat/plugins/user-search-hooks";

/**
 * Identity providers that `userLookup` can search: Slack, then providers
 * whose plugin verifies OAuth accounts or searches its accounts.
 */
export function userLookupIdentityProviders(
  app: Pick<AppContext, "plugins">,
): [string, ...string[]] {
  const plugins = new Set([
    ...getOAuthAccountProviders(app),
    ...getUserSearchProviders(app),
  ]);
  plugins.delete("slack");
  return ["slack", ...plugins];
}
