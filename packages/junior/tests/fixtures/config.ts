import { coreRegistrations } from "@/chat/plugins/core-registrations";
import type { AppContext } from "@/app/context";
import type { ChatConfig } from "@/chat/config";
import { createApnsClient } from "@/chat/notifications/apns";
import { createQueueProvider } from "@/chat/queue/provider";
import { loadConfig, type ConfigInput } from "@/config";
import type { Env } from "@/config/fields";
import type { QueueProvider } from "@/queue/contract";
import { createEngineContext } from "@/turn-steps/engine-context";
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
  const apns = createApnsClient(config.apns);
  const queue = createQueueProvider(config);
  const next: AppContext = {
    ...app,
    coreRegistrations: [],
    apns,
    config,
    queue,
    engine: createEngineContext({ ...app, config, queue }),
    close: async () => {
      await apns?.close();
    },
  };
  next.coreRegistrations = coreRegistrations(next);
  return next;
}

export function withQueue<Queue extends QueueProvider>(
  app: AppContext,
  queue: Queue,
): AppContext & { queue: Queue } {
  return { ...app, queue, engine: createEngineContext({ ...app, queue }) };
}
