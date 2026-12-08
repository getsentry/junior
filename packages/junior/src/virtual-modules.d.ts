/** Virtual module injected by juniorNitro() at build time. */
declare module "#junior/config" {
  import type { PluginCatalogConfig } from "@/chat/plugins/types";
  import type { JuniorDashboardOptions } from "@/app";
  import type { JuniorPluginSet } from "@/plugins";
  import type { PluginRouteApp } from "@sentry/junior-plugin-api";

  type VirtualDashboardConfig = JuniorDashboardOptions;

  interface VirtualDashboardOptions extends VirtualDashboardConfig {
    pluginRoutes?: Array<{
      app: PluginRouteApp;
      pluginName: string;
    }>;
  }

  export const botName: string;
  export const botDisplayName: string;
  export const createDashboardApp:
    | ((options: VirtualDashboardOptions) => {
        fetch(request: Request): Promise<Response> | Response;
      })
    | undefined;
  export const dashboard: VirtualDashboardConfig | undefined;
  export const functionMaxDurationSeconds: number;
  export const pluginSet: JuniorPluginSet | undefined;
  export const plugins: PluginCatalogConfig;
  export const pluginRuntimeRegistrations: string[];
}

/** System prompt table rendered by juniorNitro() at build time. */
declare module "#junior/system-prompts" {
  import type { SystemPromptTable } from "@/chat/system-prompt-table";

  export const systemPrompts: SystemPromptTable;
  export const personality: string;
}
