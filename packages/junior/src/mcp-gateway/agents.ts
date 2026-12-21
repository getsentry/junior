import type { AppContext } from "@/app/context-types";

export function gatewayAgentName(
  app: Pick<AppContext, "config">,
  clientId: string,
): string | undefined {
  return Object.entries(app.config.mcpGateway?.agents ?? {}).find(
    ([, allowed]) => allowed === clientId,
  )?.[0];
}
