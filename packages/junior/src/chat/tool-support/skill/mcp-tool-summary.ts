import type { ManagedMcpToolDescriptor } from "@/chat/mcp/tool-manager";
import { summarizeModelVisibleDescription } from "@/chat/tool-support/catalog-search";
import { summarizeInputSchema } from "@/chat/tool-support/schema-summary";

export interface ExposedToolSummary {
  tool_name: string;
  mcp_tool_name: string;
  provider: string;
  title?: string;
  description: string;
  input_schema?: Record<string, unknown>;
  params?: string;
}

export type ActiveMcpCatalogSummary =
  | { provider: string; available_tool_count: number }
  | { provider: string; needs_sign_in: true };

export function toExposedToolSummary(
  toolDef: ManagedMcpToolDescriptor,
  includeSchema: boolean,
): ExposedToolSummary {
  return {
    tool_name: toolDef.name,
    mcp_tool_name: toolDef.rawName,
    provider: toolDef.provider,
    ...(toolDef.title ? { title: toolDef.title } : undefined),
    ...(includeSchema
      ? { description: toolDef.description, input_schema: toolDef.parameters }
      : {
          description: summarizeModelVisibleDescription(toolDef.description),
          params: summarizeInputSchema(toolDef.parameters),
        }),
  };
}

export function mcpSchemaDisclosureKey(toolName: string): string {
  return `searchMcpTools:input_schema:${toolName}`;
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
