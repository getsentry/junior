import { createAppContext, type AppContext } from "@/app/context";
import { resolveAppContentPaths, withBuiltInSkills } from "@/chat/discovery";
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

export async function withCliAppContext<T>(
  args: {
    config?: ConfigInput | undefined;
    env: Env;
    pluginSet?: JuniorPluginSet | undefined;
    rootDir?: string | undefined;
  },
  run: (context: AppContext) => Promise<T>,
): Promise<T> {
  const context = createAppContext({
    config: loadConfig({ env: args.env, options: args.config }),
    paths: withBuiltInSkills(
      resolveAppContentPaths(args.rootDir ?? process.cwd()),
    ),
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
    await runBestEffort(() => context.close(), "cli.app_context.close_failed");
    throw error;
  }
  await context.close();
  return result;
}
