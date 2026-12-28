import type { BaseContext } from "@/base-context";

export function getConfigDefaults(
  app: Pick<BaseContext, "config">,
): Record<string, unknown> {
  return structuredClone(app.config.configDefaults);
}
