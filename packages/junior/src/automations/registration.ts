import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import { getDashboardLinkFilter } from "@/chat/dashboard-link";
import { automationCoreHooks, type AutomationHooksApp } from "./core-hooks";
import { canViewAutomationLink, resolveAutomationLink } from "./object-card";

export function automationsRegistration(
  app: AutomationHooksApp,
): CoreRegistration {
  const filter = getDashboardLinkFilter(app, "/automations/*");
  return {
    manifest: {
      name: "automations",
      displayName: "Automations",
      description: "Work that starts on a schedule or an event",
    },
    coreHooks: automationCoreHooks(app),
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
