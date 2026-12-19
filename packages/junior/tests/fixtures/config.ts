import { coreRegistrations } from "@/chat/plugins/core-registrations";
import type { AppContext } from "@/app/context";
import type { ChatConfig } from "@/chat/config";
import { createQueueProvider } from "@/chat/queue/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import { SUITE_EXPERIMENTAL } from "./suite-experimental";

export function useConfig(
  app: AppContext,
  options: ConfigInput = {},
  env: Env = {},
): AppContext {
  return withConfig(
    app,
    loadConfig({
      env: { ...process.env, ...env },
      options: { experimental: SUITE_EXPERIMENTAL, ...options },
    }),
  );
}

export function patchConfig(
  app: AppContext,
  patch: Partial<ChatConfig>,
): AppContext {
  return withConfig(app, { ...app.config, ...patch });
}

function withConfig(app: AppContext, config: ChatConfig): AppContext {
  const next = {
    ...app,
    config,
    queue: createQueueProvider(config),
    close: async () => {},
  };
  return { ...next, coreRegistrations: coreRegistrations(next) };
}
