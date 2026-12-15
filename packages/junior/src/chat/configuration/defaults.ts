import type { AppContext } from "@/app/context-types";

export function getConfigDefaults(
  app: Pick<AppContext, "config">,
): Record<string, unknown> {
  return structuredClone(app.config.configDefaults);
}
