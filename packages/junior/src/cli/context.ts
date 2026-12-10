import { createAppContext, type AppContext } from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { runBestEffort } from "@/chat/logging";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import {
  pluginCatalogConfigFromEnv,
  pluginCatalogConfigFromPluginSet,
  pluginRuntimeRegistrationsFromPluginSet,
  type JuniorPluginSet,
} from "@/plugins";

/**
 * Run one CLI command with its own app context: config from `env` and
 * `config`, plugins from the app plugin set. `env` is the CLI process env.
 * The context closes when the command ends, after its background work.
 */
export async function withCliAppContext<T>(
  args: {
    config?: ConfigInput | undefined;
    env: Env;
    pluginSet?: JuniorPluginSet | undefined;
  },
  run: (context: AppContext) => Promise<T>,
): Promise<T> {
  const context = createAppContext({
    config: loadConfig({ env: args.env, options: args.config }),
    paths: resolveAppPaths(),
    plugins: pluginRuntimeRegistrationsFromPluginSet(args.pluginSet),
    pluginConfig: args.pluginSet
      ? pluginCatalogConfigFromPluginSet(args.pluginSet)
      : pluginCatalogConfigFromEnv(args.env),
    sandboxProvider: createSandboxProvider,
  });
  let result: T;
  try {
    result = await run(context);
  } catch (error) {
    // The command's error is the one to report, not a close error after it.
    await runBestEffort(() => context.close(), "cli.app_context.close_failed");
    throw error;
  }
  await context.close();
  return result;
}
