import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { AppPaths } from "@/base-context";
import { createAttachmentStorage } from "@/chat/attachments/storage";
import type { ChatConfig } from "@/chat/config";
import { createAppSql, createAppStores } from "@/chat/db";
import { createGatewayProviderCopies } from "@/chat/gateway-providers/routing";
import { coreRegistrations } from "@/chat/plugins/core-registrations";
import { threadLinkTypes } from "@/threads/object-card";
import { createPluginServices } from "@/app/plugin-services";
import { validatePlugins } from "@/chat/plugins/registrations";
import { createPluginCatalogRuntime } from "@/chat/plugins/registry";
import { createAppSlackAdapter } from "@/chat/slack/adapter";
import { slackAttachmentSource } from "@/chat/slack/attachments";
import { createSlackFileSource } from "@/chat/slack/file-source";
import { createSlackWorkspace } from "@/chat/slack/workspace";
import { createApnsClient } from "@/chat/notifications/apns";
import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import { createQueueProvider } from "@/chat/queue/provider";
import type { SandboxProviderServices } from "@/chat/sandbox/provider";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";
import { createAppState } from "@/chat/state/adapter";

export type { AppContext } from "@/app/context-types";
export type { AppPaths } from "@/base-context";

export interface AppContextInput {
  builtSystemPrompts?: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  paths: AppPaths;
  plugins?: PluginRegistration[] | undefined;
  pluginConfig?: PluginCatalogConfig | undefined;
  sandboxProvider: (services: SandboxProviderServices) => SandboxProvider;
}

type FeatureField = "coreRegistrations" | "pluginServices";

export function withFeatures(app: Omit<AppContext, FeatureField>): AppContext {
  const shared: Omit<AppContext, "pluginServices"> = {
    ...app,
    coreRegistrations: [],
  };
  const context: AppContext = Object.assign(shared, {
    pluginServices: createPluginServices(shared),
  });
  context.coreRegistrations = coreRegistrations(context);
  return context;
}

export function createAppContext(input: AppContextInput): AppContext {
  const plugins = input.plugins ?? [];
  validatePlugins(plugins);
  const catalog = createPluginCatalogRuntime(input.paths);
  catalog.setConfig(input.pluginConfig);
  const sql = createAppSql(input.config.sql);
  const state = createAppState(input.config);
  const apns = createApnsClient(input.config.apns);
  const threadTitles = new Map<string, Promise<string | undefined>>();
  let createdSlackAdapter: SlackAdapter | undefined;
  const slackAdapter = () =>
    (createdSlackAdapter ??= createAppSlackAdapter(input.config.slack));
  const sortedPlugins = [...plugins].sort((left, right) =>
    left.manifest.name.localeCompare(right.manifest.name),
  );
  const stores = createAppStores(sql, state, sortedPlugins);
  const sandboxProvider = input.sandboxProvider({
    catalog,
    config: input.config,
    plugins: sortedPlugins,
    sql,
    state,
  });
  const app: Omit<AppContext, FeatureField> = {
    apns,
    builtSystemPrompts: input.builtSystemPrompts,
    config: input.config,
    threadLinkTypes,
    paths: input.paths,
    sql,
    stores,
    state,
    queue: createQueueProvider(input.config),
    attachmentStorage: createAttachmentStorage(input.config.attachmentStorage),
    attachmentSource: (tenant) =>
      slackAttachmentSource(
        { config: input.config, slackAdapter, state },
        tenant,
      ),
    slackFileSource: createSlackFileSource({
      config: input.config,
      slackAdapter,
    }),
    sandboxProvider,
    plugins: sortedPlugins,
    catalog,
    clock: { now: () => Date.now() },
    slackAdapter,
    slackWorkspace: createSlackWorkspace({
      config: input.config,
      slackAdapter,
      stores,
    }),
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
  return withFeatures(app);
}
