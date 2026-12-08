import type { ManagedMcpToolDescriptor } from "@/chat/mcp/tool-manager";
import { summarizeModelVisibleDescription } from "@/chat/tool-support/catalog-search";
import { summarizeInputSchema } from "@/chat/tool-support/schema-summary";

/**
 * Agent-visible MCP tool descriptor. A full descriptor has the provider
 * input schema as its argument contract; a preview has `params` only.
 */
export interface ExposedToolSummary {
  tool_name: string;
  mcp_tool_name: string;
  provider: string;
  title?: string;
  description: string;
  input_schema?: Record<string, unknown>;
  params?: string;
}

export interface ActiveMcpCatalogSummary {
  provider: string;
  available_tool_count: number;
}

/**
 * Convert a managed MCP tool descriptor into agent-visible search output.
 * Only a full descriptor has the full description and input schema, so one
 * search does not pay for every schema.
 */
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

/**
 * The Turn's operation key that records that a search returned the full
 * input schema of `toolName`. `callMcpTool` reads it to report calls of a
 * tool that the model saw only as a preview.
 */
export function mcpSchemaDisclosureKey(toolName: string): string {
  return `searchMcpTools:input_schema:${toolName}`;
}

/** Group discovered MCP tools into provider catalogs for prompt disclosure. */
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
