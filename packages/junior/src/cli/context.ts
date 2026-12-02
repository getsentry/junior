import { createAppContext, type AppContext } from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { runBestEffort } from "@/chat/logging";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { loadConfig, type ConfigInput } from "@/config";
import {
  pluginCatalogConfigFromEnv,
  pluginCatalogConfigFromPluginSet,
  pluginRuntimeRegistrationsFromPluginSet,
  type JuniorPluginSet,
} from "@/plugins";

/**
 * Run one CLI command with its own app context: config from `process.env`
 * and `config`, plugins from the app plugin set. The context closes when
 * the command ends, after its background work.
 */
export async function withCliAppContext<T>(
  args: {
    config?: ConfigInput | undefined;
    pluginSet?: JuniorPluginSet | undefined;
  },
  run: (context: AppContext) => Promise<T>,
): Promise<T> {
  const context = createAppContext({
    config: loadConfig({ env: process.env, options: args.config }),
    env: process.env,
    paths: resolveAppPaths(),
    plugins: pluginRuntimeRegistrationsFromPluginSet(args.pluginSet),
    pluginConfig: args.pluginSet
      ? pluginCatalogConfigFromPluginSet(args.pluginSet)
      : pluginCatalogConfigFromEnv(),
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
