/**
 * Runtime ownership for plugin user pages.
 *
 * This module joins registered readers with the authenticated viewer and
 * validates every plugin response before it reaches the dashboard.
 */
import type { AppContext } from "@/app/context-types";
import { createPluginCache } from "@/chat/plugins/cache";
import {
  pluginUserPageContentSchema,
  pluginUserPageLinksSchema,
  type PluginUserPageContent,
  type PluginUserPageInput,
  type PluginUserPageLink,
  type User,
} from "@sentry/junior-plugin-api";
import { createPluginLogger } from "@/chat/plugins/logging";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { getRegistrations } from "@/chat/plugins/hooks/registry";
import { apiRoutePrefix } from "@/chat/plugins/core-registrations";

/** Admin pages are hidden from everyone except Junior admins. */
function viewerCanSeePage(
  page: { navigation?: PluginUserPageLink["navigation"] },
  viewer: User | undefined,
): boolean {
  return page.navigation !== "admin" || viewer?.isAdmin === true;
}

/** List safe navigation metadata for the plugin user pages one viewer can see. */
export function readPluginUserPageLinks(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  viewer: User | undefined,
): PluginUserPageLink[] {
  return pluginUserPageLinksSchema.parse(
    getRegistrations(app).flatMap((plugin) =>
      (plugin.userPages ?? [])
        .filter((page) => viewerCanSeePage(page, viewer))
        .map((page) => ({
          description: page.description,
          id: page.id,
          label: page.label,
          navigation: page.navigation ?? "profile",
          pluginDisplayName: plugin.manifest.displayName,
          pluginName: plugin.manifest.name,
        })),
    ),
  );
}

function actionBelongsToPlugin(href: string, pluginName: string): boolean {
  const parsed = new URL(href, "http://junior.local");
  return (
    parsed.origin === "http://junior.local" &&
    parsed.pathname === href &&
    parsed.pathname.startsWith(`${apiRoutePrefix(pluginName)}/`) &&
    !parsed.search &&
    !parsed.hash
  );
}

/** Read one registered plugin user page for the authenticated viewer. */
export async function readPluginUserPage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: {
    email: string;
    pageId: string;
    pluginName: string;
    query: PluginUserPageInput;
  },
): Promise<PluginUserPageContent | undefined> {
  const plugin = getRegistrations(app).find(
    (candidate) => candidate.manifest.name === input.pluginName,
  );
  const page = plugin?.userPages?.find(
    (candidate) => candidate.id === input.pageId,
  );
  if (!plugin || !page) return undefined;
  const viewer = await resolveViewerUser(app, input.email);
  if (!viewer) {
    throw new Error("Authenticated viewer user could not be resolved");
  }
  // Read the role fresh so a revoked admin loses access on the next request.
  if (!viewerCanSeePage(page, viewer)) return undefined;

  const content = pluginUserPageContentSchema.parse(
    await page.read(
      {
        db: app.sql.db(),
        log: createPluginLogger(plugin.manifest.name),
        plugin: { name: plugin.manifest.name },
        cache: createPluginCache(app, plugin.manifest.name),
        viewer,
      },
      input.query,
    ),
  );
  if (
    content.records.some((record) =>
      record.actions?.some(
        (action) => !actionBelongsToPlugin(action.href, plugin.manifest.name),
      ),
    )
  ) {
    throw new Error(
      `Plugin user page "${plugin.manifest.name}/${page.id}" returned an action outside its API namespace.`,
    );
  }
  return content;
}
