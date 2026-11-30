import type { AppContext } from "@/app/context";
import type { PluginManifest } from "@/chat/plugins/types";
import { installTestAppContext, type TestAppContextInput } from "./app-context";

type PluginRuntime = Pick<
  PluginManifest,
  "runtimeDependencies" | "runtimePostinstall"
>;

/**
 * An app context input with one plugin that declares these sandbox runtime
 * dependencies and postinstall commands.
 */
export function pluginRuntime(runtime: PluginRuntime): TestAppContextInput {
  return {
    pluginConfig: {
      inlineManifests: [
        {
          manifest: {
            name: "runtime",
            displayName: "Runtime",
            description: "Declares sandbox runtime needs",
            configKeys: [],
            ...runtime,
          },
        },
      ],
    },
  };
}

/**
 * Install an app context for the current test with one plugin that declares
 * these sandbox runtime dependencies and postinstall commands.
 */
export function installPluginRuntime(runtime: PluginRuntime): AppContext {
  return installTestAppContext(pluginRuntime(runtime));
}
