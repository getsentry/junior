import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext, AppPaths } from "@/app/context-types";
import { createAttachmentStorage } from "@/chat/attachments/storage";
import type { ChatConfig } from "@/chat/config";
import { createAppSql, createAppStores } from "@/chat/db";
import { createGatewayProviderCopies } from "@/chat/gateway-providers/routing";
import { validatePlugins } from "@/chat/plugins/hooks/registry";
import { createPluginCatalogRuntime } from "@/chat/plugins/registry";
import { createAppSlackAdapter } from "@/chat/slack/adapter";
import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-table";
import { createQueueProvider } from "@/chat/queue/provider";
import type {
  SandboxProvider,
  SandboxProviderServices,
} from "@/chat/sandbox/provider";
import { createAppState } from "@/chat/state/adapter";
import type { Env } from "@/config/fields";

export type { AppContext, AppPaths } from "@/app/context-types";

/** What the composition root resolves before it builds the app context. */
export interface AppContextInput {
  builtSystemPrompts?: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  env: Env;
  paths: AppPaths;
  plugins?: PluginRegistration[] | undefined;
  pluginConfig?: PluginCatalogConfig | undefined;
  /** Build the app's sandbox provider from the services it uses. */
  sandboxProvider: (services: SandboxProviderServices) => SandboxProvider;
}

/**
 * Build the app services from resolved config and plugin wiring. The SQL
 * pool and the state connection open on first use. `close()` waits for
 * background title work, then releases the pool and the state.
 */
export function createAppContext(input: AppContextInput): AppContext {
  const plugins = input.plugins ?? [];
  validatePlugins(plugins);
  const catalog = createPluginCatalogRuntime(input.paths);
  // setConfig normalizes the config, as it did on the shared catalog.
  catalog.setConfig(input.pluginConfig);
  const sql = createAppSql(input.config.sql);
  const state = createAppState(input.config);
  const conversationTitles = new Map<string, Promise<string | undefined>>();
  let slackAdapter: SlackAdapter | undefined;
  const sortedPlugins = [...plugins].sort((left, right) =>
    left.manifest.name.localeCompare(right.manifest.name),
  );
  const sandboxProvider = input.sandboxProvider({
    catalog,
    config: input.config,
    plugins: sortedPlugins,
    sql,
    state,
  });
  return {
    builtSystemPrompts: input.builtSystemPrompts,
    config: input.config,
    env: input.env,
    paths: input.paths,
    sql,
    stores: createAppStores(sql, state, sortedPlugins),
    state,
    queue: createQueueProvider(input.config),
    attachmentStorage: createAttachmentStorage(input.config.attachmentStorage),
    sandboxProvider,
    plugins: sortedPlugins,
    catalog,
    clock: { now: () => Date.now() },
    slackAdapter: () =>
      (slackAdapter ??= createAppSlackAdapter(input.config.slack)),
    slackTeamDomains: { entries: new Map(), inflight: new Map() },
    slackBotTeamIds: new Map(),
    slackUsers: new Map(),
    skillDiscovery: {},
    gatewayProviderCopies: createGatewayProviderCopies(),
    conversationTitles,
    stepToolPlans: new WeakMap(),
    close: async () => {
      // Title work runs in the background and writes with this pool.
      await Promise.allSettled(conversationTitles.values());
      await Promise.all([state.close(), sql.close()]);
    },
  };
}
