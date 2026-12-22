import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-table";
import type {
  CreateDashboardApp,
  JuniorDashboardOptions,
} from "@/dashboard-routes";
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
  let config: Omit<JuniorBuild, "systemPrompts">;
  try {
    config = await import("#junior/config");
  } catch (error) {
    if (!isMissingVirtualModule(error, "#junior/config")) {
      throw error;
    }
    return undefined;
  }
  const { personality, systemPrompts }: BuiltSystemPrompts =
    await import("#junior/system-prompts");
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
