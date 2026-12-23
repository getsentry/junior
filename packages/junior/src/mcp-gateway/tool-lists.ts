import type { McpGateway } from "@sentry/junior-mcp-gateway";
import type { AppContext } from "@/app/context-types";
import { getStateValues } from "@/chat/state/adapter";

const TTL_MS = 24 * 60 * 60 * 1000;

function parseSaved(tools: unknown): unknown {
  return typeof tools === "string" ? JSON.parse(tools) : undefined;
}

export function gatewayToolLists(
  { state }: Pick<AppContext, "state">,
  userId: string,
  providers: McpGateway["providers"],
): McpGateway["toolLists"] {
  const key = (provider: string) =>
    `junior:mcp_gateway_tools:${userId}:${provider}`;
  return {
    async readAll() {
      const saved = await getStateValues(
        state,
        providers.map(({ name }) => key(name)),
      );
      return Object.fromEntries(
        providers.map(({ name }, index) => [name, parseSaved(saved[index])]),
      );
    },
    async save(provider, tools) {
      await state.set(key(provider), JSON.stringify(tools), TTL_MS);
    },
  };
}
