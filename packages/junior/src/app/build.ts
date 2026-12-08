import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-table";
import type {
  CreateDashboardApp,
  JuniorDashboardOptions,
} from "@/dashboard-routes";
import type { JuniorPluginSet } from "@/plugins";
import { isMissingVirtualModule } from "@/virtual-module";

/** What a `juniorNitro()` build bundles for `createApp()`. */
export interface JuniorBuild {
  /** The bot name that the build put in the system prompts. */
  botName: string;
  /** The name that web pages show for the bot. */
  botDisplayName: string;
  createDashboardApp?: CreateDashboardApp | undefined;
  dashboard?: JuniorDashboardOptions | undefined;
  functionMaxDurationSeconds?: number | undefined;
  pluginSet?: JuniorPluginSet | undefined;
  plugins?: PluginCatalogConfig | undefined;
  /** Names of the plugins whose runtime code the build bundled. */
  pluginRuntimeRegistrations: string[];
  /** The system prompts that the build rendered. */
  systemPrompts: BuiltSystemPrompts;
}

/**
 * Read the virtual modules of the `juniorNitro()` build that bundles this
 * server. Without a build, such as in `nitro dev`, the CLI, and tests, there
 * is no build to read.
 */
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
  // The build that bundles the config also bundles the system prompts.
  const { personality, systemPrompts } = await import("#junior/system-prompts");
  return {
    botName: config.botName,
    botDisplayName: config.botDisplayName,
    createDashboardApp: config.createDashboardApp,
    dashboard: config.dashboard,
    functionMaxDurationSeconds: config.functionMaxDurationSeconds,
    pluginSet: config.pluginSet,
    plugins: config.plugins,
    pluginRuntimeRegistrations: config.pluginRuntimeRegistrations,
    systemPrompts: { personality, systemPrompts },
  };
}
