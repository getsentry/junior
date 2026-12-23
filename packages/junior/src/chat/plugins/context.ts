import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";

export interface PluginsContext {
  plugins: PluginRegistration[];
  coreRegistrations: PluginRegistration[];
  catalog: PluginCatalogRuntime;
}
