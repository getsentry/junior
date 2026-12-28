import type { PluginRegistration } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";

export type PluginHookOutcome<T> =
  | { error: unknown; plugin: PluginRegistration }
  | { plugin: PluginRegistration; value: T };

export async function runPluginHooksAtOnce<T>(
  plugins: readonly PluginRegistration[],
  start: (plugin: PluginRegistration) => (() => Promise<T> | T) | undefined,
): Promise<PluginHookOutcome<T>[]> {
  const limit = pLimit(FAN_OUT_CONCURRENCY);
  return await Promise.all(
    plugins.flatMap((plugin) => {
      const run = start(plugin);
      return run
        ? [
            limit(run).then(
              (value): PluginHookOutcome<T> => ({ plugin, value }),
              (error: unknown): PluginHookOutcome<T> => ({ error, plugin }),
            ),
          ]
        : [];
    }),
  );
}
