import type { BaseContext } from "@/base-context";

export function shouldEmitDevAgentTrace(
  app: Pick<BaseContext, "config">,
): boolean {
  return app.config.development.enabled;
}
