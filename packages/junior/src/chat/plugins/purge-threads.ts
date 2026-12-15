import type { AppContext } from "@/app/context-types";
import { getRegistrations } from "@/chat/plugins/hooks/registry";
import { createPluginLogger } from "@/chat/plugins/logging";

/**
 * Run the `purgeThreads` hooks in the purge transaction `db`, one
 * plugin after another. A hook that fails fails the purge, so no plugin
 * keeps content of a purged transcript.
 */
export async function purgePluginThreadContent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  db: unknown,
  threadIds: string[],
): Promise<void> {
  for (const plugin of getRegistrations(app)) {
    const hook = plugin.hooks?.purgeThreads;
    if (!hook) continue;
    const name = plugin.manifest.name;
    // oxlint-disable-next-line no-await-in-loop -- The hooks share one purge transaction, which runs one query at a time.
    await hook({
      threadIds,
      db,
      log: createPluginLogger(name),
      plugin: { name },
    });
  }
}
