import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import type { JuniorDashboardOptions } from "@/dashboard-options";
import type { CreateDashboardApp } from "@/dashboard-routes";
import type { JuniorPluginSet } from "@/plugins";
import { isMissingVirtualModule } from "@/virtual-module";

export interface JuniorBuild {
  botName: string;
  botSlackName: string;
  createDashboardApp?: CreateDashboardApp | undefined;
  dashboard?: JuniorDashboardOptions | undefined;
  functionMaxDurationSeconds?: number | undefined;
  pluginSet?: JuniorPluginSet | undefined;
  plugins?: PluginCatalogConfig | undefined;
  pluginRuntimeRegistrations: string[];
  systemPrompts: BuiltSystemPrompts;
}

export async function readBuild(): Promise<JuniorBuild | undefined> {
  let config: typeof import("#junior/config");
  try {
    config = await import("#junior/config");
  } catch (error) {
    if (!isMissingVirtualModule(error, "#junior/config")) {
      throw error;
    }
    return undefined;
  }
  const { personality, systemPrompts } = await import("#junior/system-prompts");
  return {
    botName: config.botName,
    botSlackName: config.botSlackName,
    createDashboardApp: config.createDashboardApp,
    dashboard: config.dashboard,
    functionMaxDurationSeconds: config.functionMaxDurationSeconds,
    pluginSet: config.pluginSet,
    plugins: config.plugins,
    pluginRuntimeRegistrations: config.pluginRuntimeRegistrations,
    systemPrompts: { personality, systemPrompts },
  };
}
