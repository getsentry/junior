import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type {
  CoreRegistration,
  PluginServices,
} from "@/chat/plugins/core-registration";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";

export interface PluginsContext {
  plugins: PluginRegistration[];
  coreRegistrations: CoreRegistration[];
  pluginServices: PluginServices;
  catalog: PluginCatalogRuntime;
}
