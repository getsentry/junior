declare module "#junior/config" {
  import type { PluginCatalogConfig } from "@/chat/plugins/types";
  import type { JuniorDashboardOptions } from "@/dashboard-options";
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
  export const botSlackName: string;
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

declare module "#junior/system-prompts" {
  import type { SystemPromptTable } from "@/chat/system-prompt-types";

  export const systemPrompts: SystemPromptTable;
  export const personality: string;
}
