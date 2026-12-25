import type {
  PluginCodeChanges,
  PluginDecider,
  PluginInboxItems,
  PluginEmbedder,
  PluginRegistration,
  PluginThreadChanges,
  PluginThreadToolContext,
} from "@sentry/junior-plugin-api";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";

export interface PluginThreadSearch {
  decider: PluginDecider;
  embedder: PluginEmbedder;
  requesterUserId: () => Promise<string | undefined>;
}

export interface PluginServices {
  codeChanges(plugin: string): PluginCodeChanges;
  inboxItems(plugin: string, threadId: string): PluginInboxItems;
  threadChanges(plugin: string): PluginThreadChanges;
  threads(
    plugin: string,
    threadId: string,
    search: PluginThreadSearch,
  ): PluginThreadToolContext;
}

export interface PluginsContext {
  plugins: PluginRegistration[];
  coreRegistrations: PluginRegistration[];
  pluginServices: PluginServices;
  catalog: PluginCatalogRuntime;
}
