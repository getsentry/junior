// The build half of `juniorNitro()`. `juniorNitro()` reads `process.env` once
// and passes it in as the build's env.
import path from "node:path";
import { sentryOrchestrionPlugin } from "@sentry/server-utils/orchestrion/rollup";
import type { Nitro } from "nitro/types";
import { applyRolldownTreeshakeWorkaround } from "@/build/rolldown-workarounds";
import {
  copyIncludedFiles,
  copyRuntimeContent,
  resolveDashboardPublicAssetsDir,
} from "@/build/copy-build-content";
import {
  injectVirtualConfig,
  type RuntimePluginModule,
} from "@/build/virtual-config";
import { injectVirtualSystemPrompts } from "@/build/virtual-system-prompts";
import { queueCallbackRoutes } from "@/build/queue-routes";
import { resolveBotName, resolveBotSlackName } from "@/chat/bot-name";
import { resolveHomeDir } from "@/chat/discovery";
import type { Env } from "@/config/fields";
import {
  JUNIOR_AUTO_ARCHIVE_CRON_SCHEDULE,
  JUNIOR_AUTO_ARCHIVE_ROUTE,
  JUNIOR_HEARTBEAT_CRON_SCHEDULE,
  JUNIOR_HEARTBEAT_ROUTE,
  JUNIOR_RETENTION_CRON_SCHEDULE,
  JUNIOR_RETENTION_ROUTE,
} from "@/deployment";
import type {
  JuniorNitroDashboardOptions,
  JuniorNitroOptions,
  JuniorNitroPluginSource,
  JuniorPluginModuleReference,
} from "@/nitro";
import { loadPluginSetFromModule, resolvePluginModule } from "@/plugin-module";
import {
  pluginCatalogConfigFromPluginSet,
  pluginRuntimeRegistrationsFromPluginSet,
  type JuniorPluginSet,
} from "@/plugins";

const DEFAULT_FUNCTION_MAX_DURATION_SECONDS = 300;
const VERCEL_QUEUE_TRIGGER_TYPE = "queue/v2beta";
// Code Mode loads `quickjs.wasm` and its worker file from the installed
// packages at run time. A trailing `*` tells Nitro to keep these packages
// external and copy each whole package into the server output.
const CODEMODE_TRACE_DEPS = ["@earendil-works/pi-codemode*", "quickjs-wasi*"];

function isPluginModuleReference(
  value: JuniorNitroPluginSource | undefined,
): value is JuniorPluginModuleReference | string {
  return typeof value === "string" || Boolean(value && "module" in value);
}

function isPluginSet(
  value: JuniorNitroPluginSource | undefined,
): value is JuniorPluginSet {
  if (!value || typeof value !== "object") {
    return false;
  }

  return "packageNames" in value && "registrations" in value;
}

function assertSerializableDirectPluginSet(pluginSet: JuniorPluginSet): void {
  const pluginRuntimeNames = pluginRuntimeRegistrationsFromPluginSet(
    pluginSet,
  ).map((plugin) => plugin.manifest.name);
  if (pluginRuntimeNames.length === 0) {
    return;
  }

  throw new Error(
    `juniorNitro({ plugins }) cannot receive a direct defineJuniorPlugins(...) set with runtime plugin registration(s): ${pluginRuntimeNames.join(", ")}. Export the set from a runtime-safe plugin module and pass juniorNitro({ plugins: "./plugins" }) so createApp() can import the same registrations at runtime.`,
  );
}

function dashboardEnabled(
  dashboard: JuniorNitroDashboardOptions | undefined,
): boolean {
  return Boolean(dashboard && !dashboard.disabled);
}

function runtimeModuleForResolvedPluginModule(
  moduleRef: ReturnType<typeof resolvePluginModule>,
): RuntimePluginModule {
  return {
    exportName: moduleRef.exportName,
    specifier:
      moduleRef.kind === "file"
        ? moduleRef.importPath.split(path.sep).join("/")
        : moduleRef.sourceSpecifier,
  };
}

function configureVercelDeployment(
  nitro: Nitro,
  options: JuniorNitroOptions,
  env: Env,
): number {
  const defaultMaxDuration =
    options.maxDuration ?? DEFAULT_FUNCTION_MAX_DURATION_SECONDS;

  nitro.options.vercel ??= {};
  nitro.options.vercel.config ??= { version: 3 };
  nitro.options.vercel.config.crons ??= [];
  if (
    !nitro.options.vercel.config.crons.some(
      (cron) => cron.path === JUNIOR_HEARTBEAT_ROUTE,
    )
  ) {
    nitro.options.vercel.config.crons.push({
      path: JUNIOR_HEARTBEAT_ROUTE,
      schedule: JUNIOR_HEARTBEAT_CRON_SCHEDULE,
    });
  }
  if (
    !nitro.options.vercel.config.crons.some(
      (cron) => cron.path === JUNIOR_RETENTION_ROUTE,
    )
  ) {
    nitro.options.vercel.config.crons.push({
      path: JUNIOR_RETENTION_ROUTE,
      schedule: JUNIOR_RETENTION_CRON_SCHEDULE,
    });
  }
  if (
    !nitro.options.vercel.config.crons.some(
      (cron) => cron.path === JUNIOR_AUTO_ARCHIVE_ROUTE,
    )
  ) {
    nitro.options.vercel.config.crons.push({
      path: JUNIOR_AUTO_ARCHIVE_ROUTE,
      schedule: JUNIOR_AUTO_ARCHIVE_CRON_SCHEDULE,
    });
  }

  nitro.options.vercel.functions ??= {};
  nitro.options.vercel.functions.maxDuration = defaultMaxDuration;

  nitro.options.vercel.functionRules ??= {};
  const functionRules = nitro.options.vercel.functionRules;
  // Each consumer group pushes to its own callback route. Keep the other
  // triggers of that route.
  for (const { route, topic } of queueCallbackRoutes(env)) {
    const existingRule = functionRules[route] ?? {};
    const existingTriggers = Array.isArray(existingRule.experimentalTriggers)
      ? existingRule.experimentalTriggers
      : [];
    functionRules[route] = {
      ...existingRule,
      maxDuration: defaultMaxDuration,
      experimentalTriggers: [
        ...existingTriggers.filter(
          (trigger) => trigger.type !== VERCEL_QUEUE_TRIGGER_TYPE,
        ),
        { type: VERCEL_QUEUE_TRIGGER_TYPE, topic },
      ],
    };
  }

  return defaultMaxDuration;
}

// Apps route `/**` to `./server.ts`, and Nitro also detects `server.ts` as
// its server entry. With both, a 404 from the app runs the app again with the
// same Request, whose body the first run may already have read.
function dropRoutedServerEntry(nitro: Nitro): void {
  const serverEntry = nitro.options.serverEntry;
  if (!serverEntry) {
    return;
  }
  const routed = Object.values(nitro.options.routes).some(
    (route) =>
      (typeof route === "string" ? route : route.handler) ===
      serverEntry.handler,
  );
  if (routed) {
    nitro.options.serverEntry = false;
  }
}

/**
 * Configure the Vercel deployment and inject the build's virtual modules.
 * `env` is the build's env. Returns the bot names that the build uses.
 */
export function setupJuniorNitro(
  nitro: Nitro,
  options: JuniorNitroOptions,
  env: Env,
): { botName: string; botSlackName: string } {
  const cwd = path.resolve(
    options.cwd ?? nitro.options.rootDir ?? process.cwd(),
  );
  const botName = resolveBotName(options.botName, env);
  const botSlackName = resolveBotSlackName(options.botSlackName, env, botName);

  const functionMaxDurationSeconds = configureVercelDeployment(
    nitro,
    options,
    env,
  );

  dropRoutedServerEntry(nitro);
  // Artifact dev previews relay hot reload sockets. Nitro presets without
  // WebSocket support ignore it.
  nitro.options.features = { ...nitro.options.features, websocket: true };
  applyRolldownTreeshakeWorkaround(nitro);
  if (dashboardEnabled(options.dashboard)) {
    // Nitro resolves configured public assets before modules run, so
    // this entry must already have its final shape. The dashboard
    // package serves the same files from `/_junior/dashboard/assets/*`
    // when no static file matches.
    nitro.options.publicAssets.push({
      baseURL: "/_junior/dashboard/assets",
      dir: resolveDashboardPublicAssetsDir(cwd),
      fallthrough: false,
      maxAge: 31_536_000,
    });
  }
  nitro.options.traceDeps = [
    ...(nitro.options.traceDeps ?? []),
    ...CODEMODE_TRACE_DEPS,
  ];
  const pluginSource = options.plugins;
  const pluginModule = isPluginModuleReference(pluginSource)
    ? resolvePluginModule(cwd, pluginSource)
    : undefined;
  const directPluginSet = isPluginSet(pluginSource) ? pluginSource : undefined;
  if (directPluginSet) {
    assertSerializableDirectPluginSet(directPluginSet);
  }
  let pluginSetPromise: Promise<JuniorPluginSet | undefined> | undefined;
  const loadConfiguredPluginSet = () => {
    pluginSetPromise ??= pluginModule
      ? loadPluginSetFromModule(pluginModule)
      : Promise.resolve(directPluginSet);
    return pluginSetPromise;
  };
  const pluginCatalogConfig = pluginCatalogConfigFromPluginSet(directPluginSet);
  const pluginRuntimeRegistrations = pluginRuntimeRegistrationsFromPluginSet(
    directPluginSet,
  ).map((plugin) => plugin.manifest.name);
  injectVirtualConfig(nitro, {
    botName,
    botSlackName,
    functionMaxDurationSeconds,
    ...(pluginModule
      ? {
          loadPluginSet: loadConfiguredPluginSet,
          pluginModule: runtimeModuleForResolvedPluginModule(pluginModule),
        }
      : undefined),
    plugins: pluginCatalogConfig,
    pluginRuntimeRegistrations,
    dashboard: options.dashboard,
  });
  injectVirtualSystemPrompts(nitro, {
    bot: { name: botName, slackUserName: botSlackName },
    home: resolveHomeDir(cwd),
    loadPlugins: async () =>
      pluginRuntimeRegistrationsFromPluginSet(await loadConfiguredPluginSet()),
  });

  const copyBuildContent = async () => {
    const pluginSet = await loadConfiguredPluginSet();
    const compiledPluginCatalogConfig =
      pluginCatalogConfigFromPluginSet(pluginSet);
    copyRuntimeContent(
      cwd,
      nitro.options.output.serverDir,
      compiledPluginCatalogConfig?.packages,
    );
    copyIncludedFiles(
      cwd,
      nitro.options.output.serverDir,
      options.includeFiles,
    );
  };

  nitro.hooks.hook("rollup:before", (_nitro, config) => {
    config.plugins ??= [];
    if (!Array.isArray(config.plugins)) {
      throw new Error("juniorNitro needs the bundler plugins as an array");
    }
    config.plugins.push(sentryOrchestrionPlugin());
    config.plugins.push({
      name: "junior:copy-build-content",
      async writeBundle() {
        await copyBuildContent();
      },
    });
  });
  return { botName, botSlackName };
}
