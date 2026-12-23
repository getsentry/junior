import type {
  PluginCodeChanges,
  PluginInboxItems,
  PluginRegistration,
  PluginThreadChanges,
} from "@sentry/junior-plugin-api";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";

export interface PluginServices {
  codeChanges(plugin: string): PluginCodeChanges;
  inboxItems(plugin: string, threadId: string): PluginInboxItems;
  threadChanges(plugin: string): PluginThreadChanges;
}

export interface PluginsContext {
  plugins: PluginRegistration[];
  coreRegistrations: PluginRegistration[];
  pluginServices: PluginServices;
  catalog: PluginCatalogRuntime;
}
