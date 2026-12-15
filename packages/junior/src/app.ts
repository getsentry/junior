import { Hono, type Context } from "hono";
import { type BotModelConfig, type RuntimeLimits } from "@/chat/config";
import { loadConfig, type ConfigInput } from "@/config";
import { assertLoggingConfigured, logException, logWarn } from "@/chat/logging";
import { executeAgentRun } from "@/chat/agent";
import { normalizeSandboxEgressTracePropagationDomains } from "@/chat/sandbox/egress/tracing";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import type { ExperimentalFeaturesConfig } from "@/chat/experimental";
import { readBuild, type JuniorBuild } from "@/app/build";
import { createAppContext, type AppContext } from "@/app/context";
import type { JuniorAppPaths } from "@/app/context-types";
import { resolveAppPaths, withBuiltInSkills } from "@/chat/discovery";
import {
  type PluginApiRouteRegistration,
  getPluginApiRoutes,
  getPluginRoutes,
} from "@/chat/plugins/hooks/routes";
import type { MemoryOptions } from "@/chat/memory/registration";
import { readObjectLinkTypes } from "@/api/objects/resolve";
import {
  hasConfiguredPluginCatalog,
  validateBuildIncludesPluginPackages,
  validateBuildIncludesPluginRuntimeRegistrations,
} from "@/chat/app/plugin-build-checks";
import {
  validatePluginEgressCredentialHooks,
  validatePluginRegistrations,
} from "@/chat/plugins/validation";
import type { PluginRouteMethod } from "@sentry/junior-plugin-api";
import {
  pluginCatalogConfigFromEnv,
  pluginCatalogConfigFromPluginSet,
  pluginRuntimeRegistrationsFromPluginSet,
  type JuniorPluginSet,
} from "./plugins";
import { GET as healthGET } from "@/handlers/health";
import { GET as heartbeatGET } from "@/handlers/heartbeat";
import { GET as retentionGET } from "@/handlers/retention";
import { GET as autoArchiveGET } from "@/handlers/auto-archive";
import { GET as mcpOauthCallbackGET } from "@/handlers/mcp-oauth-callback";
import { GET as mcpOauthClientMetadataGET } from "@/handlers/mcp-oauth-client-metadata";
import { GET as oauthCallbackGET } from "@/handlers/oauth-callback";
import { handleSandboxEgressRoute } from "@/handlers/sandbox-egress-route";
import { GET as sandboxEgressSignalsGET } from "@/handlers/sandbox-egress-signals";
import { POST as slackWebhookPOST } from "@/handlers/slack-webhook";
import {
  JUNIOR_AUTO_ARCHIVE_ROUTE,
  JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE,
  JUNIOR_CONTEXT_COMPACTION_CALLBACK_ROUTE,
  JUNIOR_THREAD_WORK_CALLBACK_ROUTE,
  JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE,
  JUNIOR_WORKSPACE_SNAPSHOT_JOB_CALLBACK_ROUTE,
  JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE,
} from "@/deployment";
import {
  consumeThreadQueueMessage,
  createVercelThreadWorkCallback,
} from "@/chat/task-execution/vercel-callback";
import type {
  ThreadQueueMessage,
  ThreadWorkQueue,
} from "@/chat/task-execution/queue";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import {
  compat__coreChildInbox,
  compat__messageOnTargetEngine,
  compat__spawnOnTargetEngine,
} from "@/turn-steps/compat__agent-intake";
import { appendCoreAgentInput } from "@/turn-steps/ingress";
import {
  createVercelPluginTaskCallback,
  createVercelPluginTaskSender,
  type PluginTaskQueueMessage,
  type PluginTaskSendOptions,
} from "@/chat/plugins/task-queue";
import {
  processPluginTask,
  type SendPluginTask,
} from "@/chat/plugins/task-runner";
import { createVercelCacheWarmupCallback } from "@/chat/cache-warming/queue";
import { createVercelWorkspaceSnapshotJobCallback } from "@/chat/sandbox/snapshot/job-callback";
import { createVercelArtifactPublishJobCallback } from "@/artifacts/publish-job";
import { processWorkspaceSnapshotJob } from "@/chat/sandbox/snapshot/job-runner";
import { createVercelBackgroundCompactionCallback } from "@/chat/services/background-compaction-callback";
import { processBackgroundCompaction } from "@/chat/services/background-compaction";
import { sweepTurns } from "@/core/turn/sweep";
import { sweepDeliveries } from "@/delivery/sweep";
import { mountCoreQueueRoutes } from "@/app/core-queue-routes";
import { createDeploymentDelivery } from "@/turn-steps/turn-ended";
import { createEngineContext } from "@/turn-steps/engine-context";
import {
  createVercelBackgroundCompactionQueue,
  type BackgroundCompactionMessage,
  type BackgroundCompactionQueue,
} from "@/chat/services/background-compaction-queue";
import {
  createProductionThreadWorkOptions,
  createProductionSlackWebhookServices,
} from "@/chat/app/production";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import type { ThreadWorkCallbackOptions } from "@/chat/app/thread-work";
import { createAgentRunner } from "@/chat/runtime/agent-runner";
import {
  createArtifactOpenRoute,
  handleArtifactSignIn,
} from "@/artifacts/sign-in";
import { parseArtifactHost } from "@/artifacts/session";
import { serveArtifactPreview } from "@/artifacts/preview";
import { refuseUnhookedUpgrades } from "@/app/websocket-upgrades";
import { readHostManifest, serveArtifact } from "@/artifacts/serve";
import { PUBLIC_IMAGE_PATHS } from "@/chat/files/store";
import { publicImageGET } from "@/handlers/public-images";
import type { WaitUntilFn } from "@/handlers/types";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { receiveLocalOAuthCredential } from "@/chat/local/credential-sync";
import type { StateAdapter } from "chat";
import { createAcpThreads } from "@/api/acp/threads";
import { createAcpHttpHandler } from "@/api/acp/route";
import { handleMcpConsentPage } from "@/api/mcp/oauth/consent-page";
import { MCP_CONSENT_PATH } from "@/api/mcp/oauth/metadata";
import { createMcpHttpHandler, MCP_ROUTE_PATHS } from "@/api/mcp/route";
import {
  ACP_AUTHORIZATION_PATH,
  handleAcpAuthorizationPage,
} from "@/api/acp/authorization-page";
import {
  createSignInAuth,
  resolveSignInAuthConfig,
  type SignInAuth,
  type SignInAuthConfig,
} from "@/chat/sign-in/auth";
import { assertNoLegacyAllowedDomains } from "@/chat/sign-in/allowlist";
import { JUNIOR_VERSION } from "./version";
import {
  createDashboardRouteRegistrations,
  dashboardRequiresSignIn,
  validateDashboardRouteOwnership,
  type AuthenticatedRoute,
  type HostRouteRegistration,
  type JuniorDashboardOptions,
} from "./dashboard-routes";

export { defineJuniorPlugins } from "./plugins";
export { JUNIOR_VERSION };
export type {
  JuniorPluginInput,
  JuniorPluginSet,
  JuniorPluginSetOptions,
} from "./plugins";
import type { SandboxProvider } from "@/chat/sandbox/provider";
export type { JuniorBuild } from "@/app/build";
export type { JuniorDashboardOptions } from "./dashboard-routes";
export type { JuniorAppPaths } from "@/app/context-types";
export type { MemoryOptions } from "@/chat/memory/registration";
export interface JuniorAppOptions extends BotModelConfig {
  eventEmbeddings?: { enabled?: boolean };
  allowedDomains?: string[];
  allowedGroups?: string[];
  build?: JuniorBuild;
  dashboard?: JuniorDashboardOptions;
  experimental?: ExperimentalFeaturesConfig;
  guardian?: { credentialProbingGroups?: string[] };
  limits?: RuntimeLimits;
  memory?: MemoryOptions;
  slack?: {
    processingReactionEmoji?: string;
    completedReactionEmoji?: string;
    allowedBotUserIds?: string[];
    autoJoinNewChannels?: boolean;
  };
  configDefaults?: Record<string, unknown>;
  conversationWork?: (context: AppContext) => ThreadWorkCallbackOptions;
  conversationWorkQueue?: (
    consume: (
      message: ThreadQueueMessage,
      delivery: { messageId: string },
    ) => Promise<void>,
  ) => ThreadWorkQueue;
  pluginTaskQueue?: (
    consume: (
      message: PluginTaskQueueMessage,
      delivery?: { deliveryCount: number },
    ) => Promise<void>,
  ) => {
    send(
      message: PluginTaskQueueMessage,
      options?: PluginTaskSendOptions,
    ): Promise<void>;
  };
  backgroundCompactionQueue?: (
    consume: (message: BackgroundCompactionMessage) => Promise<void>,
  ) => BackgroundCompactionQueue;
  plugins?: JuniorPluginSet;
  paths?: JuniorAppPaths;
  queue?: {
    apiUrl?: string | undefined;
  };
  sandbox?: {
    provider?: SandboxProvider | undefined;
    vcpus?: number | undefined;
    egressTracePropagationDomains?: string[] | undefined;
  };
  turnEngine?: "main" | "core" | undefined;
  waitUntil?: WaitUntilFn;
}

async function defaultWaitUntil(): Promise<WaitUntilFn> {
  try {
    const { waitUntil } = await import("@vercel/functions");
    return (task) => {
      const promise = typeof task === "function" ? task() : task;
      waitUntil(promise);
    };
  } catch {
    return (task) => {
      const promise = typeof task === "function" ? task() : task;
      promise.catch(console.error);
    };
  }
}

function appConfigInput(
  options: JuniorAppOptions | undefined,
  build: JuniorBuild | undefined,
): ConfigInput {
  const dashboard = options?.dashboard ?? build?.dashboard;
  return {
    bot: {
      modelId: options?.modelId,
      decisionModelId: options?.decisionModelId,
      embeddingModelId: options?.embeddingModelId,
      fastModelId: options?.fastModelId,
      rerankingModelId: options?.rerankingModelId,
      guardianModelId: options?.guardianModelId,
      imageGenerationModelId: options?.imageGenerationModelId,
      transcriptionModelId: options?.transcriptionModelId,
      visionModelId: options?.visionModelId,
      webSearchModelId: options?.webSearchModelId,
      refusalFallbackModelId: options?.refusalFallbackModelId,
      name: build?.botName,
      slackUserName: build?.botSlackName,
    },
    configDefaults: options?.configDefaults,
    dashboard: dashboard && {
      basePath: dashboard.basePath,
      baseURL: dashboard.baseURL,
      disabled: dashboard.disabled,
    },
    deployment: {
      configuredBaseUrl: dashboard?.baseURL?.trim() || undefined,
    },
    eventEmbeddings: options?.eventEmbeddings,
    experimental: options?.experimental,
    functionMaxDurationSeconds: build?.functionMaxDurationSeconds,
    limits: options?.limits,
    memory: {
      disableExtraction: options?.memory?.disableExtraction,
      disableRecall: options?.memory?.disableRecall,
      modelId: options?.memory?.modelId?.trim() || undefined,
    },
    queue: { apiUrl: options?.queue?.apiUrl },
    sandbox: { vcpus: options?.sandbox?.vcpus },
    slack: {
      completedReactionEmoji: options?.slack?.completedReactionEmoji,
      processingReactionEmoji: options?.slack?.processingReactionEmoji,
    },
    trust: {
      allowedBotUserIds: options?.slack?.allowedBotUserIds,
      allowedDomains: options?.allowedDomains,
      allowedGroups: options?.allowedGroups,
      credentialProbingGroups: options?.guardian?.credentialProbingGroups,
    },
    turnEngine: options?.turnEngine,
  };
}

function warnUnregisteredConfigDefaults(
  catalog: AppContext["catalog"],
  defaults: Record<string, unknown> | undefined,
): void {
  for (const key of Object.keys(defaults ?? {})) {
    if (!catalog.isConfigKey(key)) {
      logWarn("config.default.unregistered", { "app.config.key": key });
    }
  }
}

function mountRoutes(app: Hono, routes: HostRouteRegistration[]): void {
  for (const route of routes) {
    const handler = (c: Context) => route.handler(c.req.raw);
    const methods =
      typeof route.method === "string"
        ? [route.method]
        : (route.method ?? ["ALL"]);
    const explicitMethods = methods.filter(
      (method): method is Exclude<PluginRouteMethod, "ALL"> => method !== "ALL",
    );

    if (methods.includes("ALL")) {
      app.all(route.path, handler);
    } else if (explicitMethods.length > 0) {
      app.on(explicitMethods, route.path, handler);
    }
  }
}

export interface JuniorApp {
  app: Hono;
  context: AppContext;
}

export async function createApp(
  options?: JuniorAppOptions,
): Promise<JuniorApp> {
  if (options && "botName" in options) {
    throw new Error(
      "createApp({ botName }) was removed; set botName in juniorNitro() instead",
    );
  }
  assertLoggingConfigured();
  const build = options?.build ? options.build : await readBuild();
  const dashboard = options?.dashboard ?? build?.dashboard;
  const configuredPlugins = options?.plugins ?? build?.pluginSet;
  const plugins = pluginRuntimeRegistrationsFromPluginSet(configuredPlugins);
  const pluginConfig = configuredPlugins
    ? pluginCatalogConfigFromPluginSet(configuredPlugins)
    : (build?.plugins ?? pluginCatalogConfigFromEnv());
  if (configuredPlugins) {
    validateBuildIncludesPluginPackages(pluginConfig, build);
  }
  validateBuildIncludesPluginRuntimeRegistrations(plugins, build);
  const shouldValidatePluginCatalog =
    hasConfiguredPluginCatalog(pluginConfig) ||
    Boolean(configuredPlugins?.registrations.length) ||
    Boolean(Object.keys(options?.configDefaults ?? {}).length);
  const config = loadConfig({
    env: process.env,
    options: appConfigInput(options, build),
  });
  const sandboxProvider = options?.sandbox?.provider;
  const context = createAppContext({
    builtSystemPrompts: build?.systemPrompts,
    config,
    paths: options?.paths
      ? withBuiltInSkills(options.paths)
      : resolveAppPaths(),
    plugins,
    pluginConfig,
    sandboxProvider: sandboxProvider
      ? () => sandboxProvider
      : createSandboxProvider,
  });
  try {
    context.sql.db();
    return await mountApp({
      configuredPlugins,
      context,
      dashboard,
      options,
      plugins,
      build,
      shouldValidatePluginCatalog,
    });
  } catch (error) {
    void context.close().catch(() => undefined);
    throw error;
  }
}

interface AppMount {
  build: JuniorBuild | undefined;
  configuredPlugins: JuniorAppOptions["plugins"];
  context: AppContext;
  dashboard: JuniorAppOptions["dashboard"];
  options: JuniorAppOptions | undefined;
  plugins: ReturnType<typeof pluginRuntimeRegistrationsFromPluginSet>;
  shouldValidatePluginCatalog: boolean;
}

async function mountApp({
  build,
  configuredPlugins,
  context,
  dashboard,
  options,
  plugins,
  shouldValidatePluginCatalog,
}: AppMount): Promise<JuniorApp> {
  const { config } = context;
  const events = createEventAppPublisher(context, {
    conversationWork: () => ({
      ...getThreadWorkOptions(),
      queue: threadWorkQueue,
    }),
  });
  const sandboxEgressTracePropagationDomains =
    normalizeSandboxEgressTracePropagationDomains(
      options?.sandbox?.egressTracePropagationDomains,
    );
  warnUnregisteredConfigDefaults(context.catalog, options?.configDefaults);
  assertNoLegacyAllowedDomains(Object.keys(dashboard ?? {}));
  const allowedDomains = context.config.trust.allowedDomains;
  if (
    allowedDomains.length === 0 &&
    context.config.trust.allowedGroups.length === 0
  ) {
    logWarn("app.allowed_domains.unset", {
      "app.reason":
        "allowedDomains is empty, so any Slack workspace member can use the bot",
    });
  }
  const dispatchForIdentity = createIdentityDispatcher(context, {
    conversationWorkQueue: () => threadWorkQueue,
  });
  const signInConfig: SignInAuthConfig | undefined =
    dashboard && !dashboard.disabled
      ? resolveSignInAuthConfig(
          context,
          config.bot.name,
          allowedDomains,
          dashboard,
        )
      : undefined;
  if (shouldValidatePluginCatalog) {
    context.catalog.getSignature();
    validatePluginRegistrations(
      context.catalog,
      configuredPlugins?.registrations ?? [],
    );
    validatePluginEgressCredentialHooks(
      context.catalog,
      configuredPlugins?.registrations ?? [],
    );
  }
  const pluginRoutes = getPluginRoutes({
    app: context,
    dispatchForIdentity,
    events,
    sendPluginTask: (message, options) => sendPluginTask(message, options),
    showInboxItem: createInboxItemShow(context, () => context.slackAdapter()),
  });
  let pluginApiRoutes: PluginApiRouteRegistration[] = [];
  if (dashboard && !dashboard.disabled) {
    pluginApiRoutes = getPluginApiRoutes(context);
    readObjectLinkTypes(context, plugins);
  }

  const waitUntil = options?.waitUntil ?? (await defaultWaitUntil());
  const tracePropagation = { domains: sandboxEgressTracePropagationDomains };
  const providedThreadWork = options?.conversationWork?.(context);
  const threadWorkQueue: ThreadWorkQueue =
    providedThreadWork?.queue ??
    options?.conversationWorkQueue?.((message, delivery) =>
      consumeThreadQueueMessage(context, message, {
        ...getThreadWorkOptions(),
        messageId: delivery.messageId,
      }),
    ) ??
    createVercelThreadWorkQueue(context);
  const pluginTaskQueue = options?.pluginTaskQueue?.((message, delivery) =>
    processPluginTask(message, {
      app: context,
      deliveryCount: delivery?.deliveryCount,
      events,
      sendPluginTask: (task, sendOptions) => sendPluginTask(task, sendOptions),
      showInboxItem: createInboxItemShow(context, () => context.slackAdapter()),
    }),
  );
  const sendPluginTask: SendPluginTask = pluginTaskQueue
    ? (message, sendOptions) => pluginTaskQueue.send(message, sendOptions)
    : createVercelPluginTaskSender(context);
  const backgroundCompactionQueue =
    options?.backgroundCompactionQueue?.((message) =>
      processBackgroundCompaction(context, message),
    ) ?? createVercelBackgroundCompactionQueue(context);
  const { attachmentStorage } = context;
  const agentRunner = createAgentRunner(executeAgentRun, {
    app: context,
    attachmentStorage,
    backgroundCompactionQueue,
    bindMessageAgent: (request) =>
      compat__messageOnTargetEngine(context, request.conversationId, {
        core: bindMessageAgent(context, request, {
          agentInbox: async (message, childActor) =>
            await appendCoreAgentInput(context, message, {
              childActor,
              senderTurnId: request.turnId,
            }),
          queue: threadWorkQueue,
          turnInbox: compat__coreChildInbox(context),
        }),
        main: bindMessageAgent(context, request, {
          queue: threadWorkQueue,
        }),
      }),
    bindSpawnAgent: (request) =>
      compat__spawnOnTargetEngine(context, request.conversationId, {
        core: bindSpawnAgent(context, request, {
          maxAgentDepth: config.bot.maxAgentDepth,
          turnInbox: compat__coreChildInbox(context),
        }),
        main: bindSpawnAgent(context, request, {
          maxAgentDepth: config.bot.maxAgentDepth,
          queue: threadWorkQueue,
        }),
      }),
    conversationWorkQueue: threadWorkQueue,
    tracePropagation,
  });
  const runtimeServiceOverrides = {
    agentRunner,
    sandbox: { tracePropagation },
    visionContext: { attachmentStorage },
  };
  let threadWorkOptions: ThreadWorkCallbackOptions | undefined;
  const getThreadWorkOptions = (): ThreadWorkCallbackOptions => {
    threadWorkOptions ??=
      providedThreadWork ??
      createProductionThreadWorkOptions({
        agentRunner,
        app: context,
        queue: threadWorkQueue,
        sendPluginTask,
        services: runtimeServiceOverrides,
        waitUntil,
      });
    return threadWorkOptions;
  };
  let acpRuntime:
    | {
        handleRequest(request: Request): Promise<Response>;
        state: StateAdapter;
      }
    | undefined;
  const getAcpRuntime = () => {
    if (acpRuntime) return acpRuntime;
    const work = getThreadWorkOptions();
    const state = context.state;
    acpRuntime = {
      handleRequest: createAcpHttpHandler({
        ...(dashboard && !dashboard.disabled
          ? {
              browserAuth: {
                agentName: config.bot.name,
                baseURL: context.config.deployment.baseUrl,
              },
            }
          : undefined),
        conversations: createAcpThreads(context, {
          conversationStore: work.conversationStore,
          coreTurns: engineCtx,
          sql: context.sql,
          eventStore: context.stores.events,
          queue: threadWorkQueue,
          state,
        }),
        onError: (error, event, attributes) =>
          void logException(error, event, { ...attributes, platform: "acp" }),
        state,
        version: JUNIOR_VERSION,
      }),
      state,
    };
    return acpRuntime;
  };
  const mcpEnabled = dashboardRequiresSignIn(context, dashboard);
  const mcpConsentRoute: AuthenticatedRoute = {
    handler: (request, user) =>
      handleMcpConsentPage({
        agentName: config.bot.name,
        baseURL: context.config.deployment.baseUrl,
        request,
        state: context.state,
        user,
      }),
    method: ["GET", "POST"],
    path: MCP_CONSENT_PATH,
  };
  const artifactsBaseUrl = config.deployment.baseUrl;
  const artifactsDomain =
    dashboard && !dashboard.disabled && artifactsBaseUrl
      ? config.artifacts.domain
      : undefined;
  if (
    artifactsDomain &&
    artifactsBaseUrl &&
    parseArtifactHost(new URL(artifactsBaseUrl).host, artifactsDomain)
  ) {
    throw new Error(
      "JUNIOR_ARTIFACTS_DOMAIN must not contain the dashboard host",
    );
  }
  const authenticatedRoutes: AuthenticatedRoute[] =
    dashboard && !dashboard.disabled
      ? [
          {
            handler: (request, user) =>
              handleAcpAuthorizationPage({
                agentName: config.bot.name,
                request,
                state: getAcpRuntime().state,
                user,
              }),
            method: ["GET", "POST"],
            path: ACP_AUTHORIZATION_PATH,
          },
          ...(mcpEnabled ? [mcpConsentRoute] : []),
          ...(artifactsDomain && signInConfig
            ? [
                createArtifactOpenRoute(
                  context,
                  artifactsDomain,
                  signInConfig.sessionMaxAgeSeconds,
                ),
              ]
            : []),
        ]
      : [];
  validateDashboardRouteOwnership({
    authenticatedRoutes,
    coreRoutePaths: mcpEnabled ? MCP_ROUTE_PATHS : [],
    dashboard,
    routes: pluginRoutes,
  });
  const signInAuth: SignInAuth | undefined = signInConfig
    ? createSignInAuth(context, signInConfig)
    : undefined;
  const slackWebhookServices = {
    ...createProductionSlackWebhookServices({
      app: context,
      queue: threadWorkQueue,
      services: runtimeServiceOverrides,
    }),
    autoJoinNewChannels: options?.slack?.autoJoinNewChannels === true,
  };

  const app = new Hono();

  app.onError((err, c) => {
    logException(err, "route.unhandled.exception");
    return c.text("Internal Server Error", 500);
  });
  app.use("*", refuseUnhookedUpgrades);

  if (artifactsDomain && artifactsBaseUrl) {
    const dashboardOrigin = new URL(artifactsBaseUrl).origin;
    app.use("*", async function artifactHost(c, next) {
      const host = parseArtifactHost(new URL(c.req.url).host, artifactsDomain);
      if (!host) return await next();
      const signIn = await handleArtifactSignIn(context, c.req.raw);
      if (signIn) return signIn;
      return host.dev
        ? await serveArtifactPreview({
            app: context,
            dashboardOrigin,
            request: c.req.raw,
            slug: host.slug,
          })
        : await serveArtifact({
            cdnCache: !host.version,
            dashboardOrigin,
            readManifest: () =>
              readHostManifest(context, { ...host, request: c.req.raw }),
            request: c.req.raw,
            slug: host.slug,
            storage: context.attachmentStorage,
          });
    });
  }

  app.use("*", async function sandboxEgress(c, next) {
    return await handleSandboxEgressRoute(
      context,
      c.req.raw,
      sandboxEgressTracePropagationDomains,
      next,
    );
  });

  app.on(["GET", "POST", "DELETE"], "/api/acp", (c) =>
    getAcpRuntime().handleRequest(c.req.raw),
  );
  if (mcpEnabled) {
    let handleMcpRequest: ReturnType<typeof createMcpHttpHandler> | undefined;
    app.on(["GET", "POST", "DELETE"], MCP_ROUTE_PATHS, (c) => {
      handleMcpRequest ??= createMcpHttpHandler({
        allowedDomains,
        app: context,
        baseURL: context.config.deployment.baseUrl,
        attachmentStorage,
        queue: threadWorkQueue,
        state: context.state,
      });
      return handleMcpRequest(c.req.raw);
    });
  }
  mountRoutes(app, pluginRoutes);
  mountRoutes(
    app,
    await createDashboardRouteRegistrations({
      allowedDomains,
      app: context,
      auth: signInAuth,
      authenticatedRoutes,
      conversationWorkQueue: threadWorkQueue,
      dashboard:
        dashboard && signInConfig
          ? { ...dashboard, baseURL: signInConfig.baseURL }
          : dashboard,
      createDashboardApp: build?.createDashboardApp,
      pluginRoutes: pluginApiRoutes,
    }),
  );

  app.get("/", () => healthGET());
  app.get("/health", () => healthGET());
  for (const prefix of PUBLIC_IMAGE_PATHS) {
    app.get(`${prefix}:filename`, (c) =>
      publicImageGET({
        db: context.sql,
        filename: c.req.param("filename"),
        storage: attachmentStorage,
      }),
    );
  }

  app.get("/api/oauth/callback/mcp/:provider", (c) => {
    return mcpOauthCallbackGET(
      context,
      c.req.raw,
      c.req.param("provider"),
      waitUntil,
      {
        botName: context.config.bot.name,
        conversationWorkQueue: threadWorkQueue,
        engineCtx,
      },
    );
  });

  app.get("/api/oauth/client-metadata/mcp/:provider", (c) =>
    mcpOauthClientMetadataGET(context, c.req.param("provider")),
  );

  app.get("/api/oauth/callback/:provider", (c) => {
    return oauthCallbackGET(
      context,
      c.req.raw,
      c.req.param("provider"),
      waitUntil,
      {
        botName: context.config.bot.name,
        catalog: context.catalog,
        conversationWorkQueue: threadWorkQueue,
        engineCtx,
      },
    );
  });

  app.get("/api/internal/sandbox-egress/signals", (c) => {
    return sandboxEgressSignalsGET(context, c.req.raw);
  });

  app.post("/api/internal/local-oauth-credentials", (c) => {
    return receiveLocalOAuthCredential(context, c.req.raw);
  });

  let agentContinuePOST:
    | ReturnType<typeof createVercelThreadWorkCallback>
    | undefined;
  let pluginTaskPOST:
    | ReturnType<typeof createVercelPluginTaskCallback>
    | undefined;
  const engineCtx = createEngineContext(context, {
    backgroundCompaction: { app: context, queue: backgroundCompactionQueue },
  });
  app.post(JUNIOR_THREAD_WORK_CALLBACK_ROUTE, (c) => {
    agentContinuePOST ??= createVercelThreadWorkCallback(
      context,
      getThreadWorkOptions(),
    );
    return agentContinuePOST(c.req.raw);
  });
  app.post(JUNIOR_PLUGIN_TASK_CALLBACK_ROUTE, (c) => {
    pluginTaskPOST ??= createVercelPluginTaskCallback({
      app: context,
      events,
      sendPluginTask,
      showInboxItem: createInboxItemShow(context, () => context.slackAdapter()),
    });
    return pluginTaskPOST(c.req.raw);
  });
  app.post(JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE, (c) =>
    createVercelArtifactPublishJobCallback(context)(c.req.raw),
  );
  let workspaceSnapshotJobPOST:
    | ReturnType<typeof createVercelWorkspaceSnapshotJobCallback>
    | undefined;
  app.post(JUNIOR_WORKSPACE_SNAPSHOT_JOB_CALLBACK_ROUTE, (c) => {
    workspaceSnapshotJobPOST ??= createVercelWorkspaceSnapshotJobCallback(
      context,
      (message) =>
        processWorkspaceSnapshotJob(context, message, {
          queue: threadWorkQueue,
        }),
    );
    return workspaceSnapshotJobPOST(c.req.raw);
  });
  let cacheWarmupPOST:
    | ReturnType<typeof createVercelCacheWarmupCallback>
    | undefined;
  app.post(JUNIOR_CACHE_WARMUP_CALLBACK_ROUTE, (c) => {
    cacheWarmupPOST ??= createVercelCacheWarmupCallback(context);
    return cacheWarmupPOST(c.req.raw);
  });
  let backgroundCompactionPOST:
    | ReturnType<typeof createVercelBackgroundCompactionCallback>
    | undefined;
  app.post(JUNIOR_CONTEXT_COMPACTION_CALLBACK_ROUTE, (c) => {
    backgroundCompactionPOST ??=
      createVercelBackgroundCompactionCallback(context);
    return backgroundCompactionPOST(c.req.raw);
  });
  mountCoreQueueRoutes(app, {
    context,
    engineCtx,
    attachmentStorage,
    conversationWorkQueue: threadWorkQueue,
    sendPluginTask,
    sandboxTracePropagation: tracePropagation,
    delivery: createDeploymentDelivery(context, {
      getSlackAdapter: () => context.slackAdapter(),
    }),
  });

  app.get("/api/internal/heartbeat", (c) => {
    return heartbeatGET(c.req.raw, waitUntil, {
      app: context,
      conversationWorkQueue: threadWorkQueue,
      dispatchForIdentity,
      events,
      sendPluginTask,
      showInboxItem: createInboxItemShow(context, () => context.slackAdapter()),
      sweepTurns: async () => {
        if (context.config.conversationWorkEnabled) {
          await sweepTurns(engineCtx);
        } else {
          logWarn("conversation.work.recovery.disabled");
        }
        await sweepDeliveries(engineCtx);
      },
    });
  });

  app.get("/api/internal/retention", (c) => {
    return retentionGET(c.req.raw, context);
  });

  app.get(JUNIOR_AUTO_ARCHIVE_ROUTE, (c) => {
    return autoArchiveGET(context, c.req.raw);
  });

  app.post("/api/webhooks/slack", (c) => {
    return slackWebhookPOST(c.req.raw, waitUntil, slackWebhookServices);
  });

  app.post("/api/webhooks/:platform", (c) => {
    return new Response(`Unknown platform: ${c.req.param("platform")}`, {
      status: 404,
    });
  });

  return { app, context };
}
