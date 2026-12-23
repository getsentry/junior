import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { getDashboardLinkFilter } from "@/chat/dashboard-link";
import { canViewAutomationLink, resolveAutomationLink } from "./object-card";

export function automationsRegistration(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
): PluginRegistration {
  const filter = getDashboardLinkFilter(app, "/automations/*");
  return {
    manifest: {
      name: "automations",
      displayName: "Automations",
      description: "Work that starts on a schedule or an event",
    },
    objectLinks: filter
      ? [
          {
            cacheOnlyReads: true,
            canView: (ctx, url) => canViewAutomationLink(app, ctx.viewer, url),
            filters: [filter],
            label: () => "Automation",
            objectTypes: ["automation"],
            resolve: (ctx, url) => resolveAutomationLink(app, ctx.viewer, url),
          },
        ]
      : [],
  };
}
