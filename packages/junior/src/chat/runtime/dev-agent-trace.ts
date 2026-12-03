import type { AppContext } from "@/app/context-types";

export function shouldEmitDevAgentTrace(
  app: Pick<AppContext, "config">,
): boolean {
  return app.config.development.enabled;
}
