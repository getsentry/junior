import type { AppContext } from "@/app/context";
import type { PluginManifest } from "@/chat/plugins/types";
import { createTestAppContext, type TestAppContextInput } from "./app-context";

type PluginRuntime = Pick<
  PluginManifest,
  "runtimeDependencies" | "runtimePostinstall"
>;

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

export function installPluginRuntime(runtime: PluginRuntime): AppContext {
  return createTestAppContext(pluginRuntime(runtime));
}
