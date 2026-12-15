import * as z from "zod";
import type { Env } from "@/config/fields";

export const pluginEnvSchema = z.record(z.string(), z.string()).default({});

export function readPluginEnv(env: Env): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}
