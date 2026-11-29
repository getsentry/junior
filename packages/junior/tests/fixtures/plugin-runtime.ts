import type { PluginManifest } from "@/chat/plugins/types";
import { installTestAppContext } from "./app-context";

/**
 * Install an app context for the current test with one plugin that declares
 * these sandbox runtime dependencies and postinstall commands.
 */
export function installPluginRuntime(
  runtime: Pick<PluginManifest, "runtimeDependencies" | "runtimePostinstall">,
): void {
  installTestAppContext({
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
  });
}
