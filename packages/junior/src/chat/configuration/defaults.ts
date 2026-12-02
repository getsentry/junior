import type { AppContext } from "@/app/context-types";

/**
 * Return the install-wide configuration defaults (empty object when none set).
 * Each call returns a copy, so a caller cannot change config.
 */
export function getConfigDefaults(
  app: Pick<AppContext, "config">,
): Record<string, unknown> {
  return structuredClone(app.config.configDefaults);
}
