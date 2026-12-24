import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { ManagedMcpToolDescriptor } from "@/chat/mcp/tool-manager";

export function mcpSchemaDisclosureKey(toolName: string): string {
  return `mcp:input_schema:${toolName}`;
}

export function toActiveMcpCatalogSummaries(
  toolDefs: ManagedMcpToolDescriptor[],
): ActiveMcpCatalogSummary[] {
  const countsByProvider = new Map<string, number>();
  for (const toolDef of toolDefs) {
    countsByProvider.set(
      toolDef.provider,
      (countsByProvider.get(toolDef.provider) ?? 0) + 1,
    );
  }

  return [...countsByProvider.entries()]
    .map(([provider, availableToolCount]) => ({
      provider,
      available_tool_count: availableToolCount,
    }))
    .sort((left, right) => left.provider.localeCompare(right.provider));
}
