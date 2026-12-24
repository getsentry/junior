import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext, AppPaths } from "@/app/context-types";
import { createAttachmentStorage } from "@/chat/attachments/storage";
import type { ChatConfig } from "@/chat/config";
import { createAppSql, createAppStores } from "@/chat/db";
import { createGatewayProviderCopies } from "@/chat/gateway-providers/routing";
import { coreRegistrations } from "@/chat/plugins/core-registrations";
import { validatePlugins } from "@/chat/plugins/hooks/registry";
import { createPluginCatalogRuntime } from "@/chat/plugins/registry";
import { createAppSlackAdapter } from "@/chat/slack/adapter";
import { createApnsClient } from "@/chat/notifications/apns";
import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import { createQueueProvider } from "@/chat/queue/provider";
import type { SandboxProviderServices } from "@/chat/sandbox/provider";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";
import { createAppState } from "@/chat/state/adapter";
// ast-grep-ignore: no-engine-context-outside-root -- the composition root
import { createEngineContext } from "@/turn-steps/engine-context";

export type { AppContext, AppPaths } from "@/app/context-types";

export interface AppContextInput {
  builtSystemPrompts?: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  paths: AppPaths;
  plugins?: PluginRegistration[] | undefined;
  pluginConfig?: PluginCatalogConfig | undefined;
  sandboxProvider: (services: SandboxProviderServices) => SandboxProvider;
}

export function createAppContext(input: AppContextInput): AppContext {
  const plugins = input.plugins ?? [];
  validatePlugins(plugins);
  const catalog = createPluginCatalogRuntime(input.paths);
  catalog.setConfig(input.pluginConfig);
  const sql = createAppSql(input.config.sql);
  const state = createAppState(input.config);
  const apns = createApnsClient(input.config.apns);
  const queue = createQueueProvider(input.config);
  const threadTitles = new Map<string, Promise<string | undefined>>();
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
  const stores = createAppStores(sql, state, sortedPlugins);
  const app: Omit<AppContext, "coreRegistrations"> = {
    apns,
    builtSystemPrompts: input.builtSystemPrompts,
    config: input.config,
    paths: input.paths,
    sql,
    stores,
    state,
    queue,
    attachmentStorage: createAttachmentStorage(input.config.attachmentStorage),
    sandboxProvider,
    plugins: sortedPlugins,
    catalog,
    clock: { now: () => Date.now() },
    engine: createEngineContext({
      config: input.config,
      queue,
      sql,
      state,
      stores,
    }),
    slackAdapter: () =>
      (slackAdapter ??= createAppSlackAdapter(input.config.slack)),
    slackTeamDomains: { entries: new Map(), inflight: new Map() },
    slackBotTeamIds: new Map(),
    slackUsers: new Map(),
    skillDiscovery: {},
    gatewayProviderCopies: createGatewayProviderCopies(),
    threadTitles,
    stepToolPlans: new WeakMap(),
    close: async () => {
      await Promise.allSettled(threadTitles.values());
      await Promise.all([state.close(), sql.close(), apns?.close()]);
    },
  };
  const context: AppContext = { ...app, coreRegistrations: [] };
  context.coreRegistrations = coreRegistrations(context);
  return context;
}
