import type {
  ManagedMcpToolDescriptor,
  McpAuthorizationContext,
} from "@/chat/mcp/tool-manager";
import * as z from "zod";
import { mcpAuthRequired } from "@/chat/services/auth-pause";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import {
  PARAMS_PREVIEW_HINT,
  parameterText,
  summarizeModelVisibleDescription,
} from "@/chat/tool-support/catalog-search";
import {
  mcpSchemaDisclosureKey,
  toExposedToolSummary,
} from "@/chat/tool-support/skill/mcp-tool-summary";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

const DEFAULT_MAX_RESULTS = 5;
const MAX_RESULTS = 20;

const providerSummarySchema = z
  .object({
    provider: z.string(),
    description: z.string(),
    active: z.boolean(),
  })
  .strict();

const exposedToolSummarySchema = z
  .object({
    tool_name: z.string(),
    mcp_tool_name: z.string(),
    provider: z.string(),
    title: z.string().optional(),
    description: z.string(),
    input_schema: z.record(z.string(), z.unknown()).optional(),
    params: z.string().optional(),
  })
  .strict();

const searchMcpToolsOutputSchema = juniorToolOutputSchema
  .extend({
    query: z.string().nullable(),
    provider: z.string().nullable(),
    total_active_tools: z.number().int().nonnegative(),
    returned_tools: z.number().int().nonnegative(),
    execution_tool: z.literal("callMcpTool"),
    available_providers: z.array(providerSummarySchema),
    tools: z.array(exposedToolSummarySchema),
  })
  .strict();

interface RankedTool {
  tool: ManagedMcpToolDescriptor;
  score: number;
}

interface ProviderSummary {
  provider: string;
  description: string;
  active: boolean;
}

interface SearchMcpToolManager {
  activateProvider(
    provider: string,
    authorizationContext?: McpAuthorizationContext,
  ): Promise<boolean>;
  getActiveToolCatalog(options?: {
    provider?: string;
  }): ManagedMcpToolDescriptor[];
  getAvailableProviderCatalog(): ProviderSummary[];
  isAuthorizationPending(provider: string): boolean;
}

interface RankedProvider {
  provider: ProviderSummary;
  score: number;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim();
}

function searchableToolText(toolDef: ManagedMcpToolDescriptor): string {
  return normalize(
    [
      toolDef.name,
      toolDef.rawName,
      toolDef.title,
      toolDef.provider,
      toolDef.description,
      ...parameterText(toolDef.parameters),
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function scoreTool(toolDef: ManagedMcpToolDescriptor, query: string): number {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) {
    return 0;
  }

  const normalizedName = normalize(toolDef.name);
  const normalizedRawName = normalize(toolDef.rawName);
  const text = searchableToolText(toolDef);
  let score = 0;

  if (
    normalizedName === normalizedQuery ||
    normalizedRawName === normalizedQuery
  ) {
    score += 100;
  }
  if (normalizedName.includes(normalizedQuery)) {
    score += 50;
  }
  if (normalizedRawName.includes(normalizedQuery)) {
    score += 45;
  }
  if (text.includes(normalizedQuery)) {
    score += 25;
  }

  for (const term of normalizedQuery.split(/\s+/).filter(Boolean)) {
    if (normalizedName.includes(term)) {
      score += 12;
    }
    if (normalizedRawName.includes(term)) {
      score += 10;
    }
    if (text.includes(term)) {
      score += 4;
    }
  }

  return score;
}

function scoreProvider(provider: ProviderSummary, query: string): number {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) {
    return 0;
  }

  const normalizedName = normalize(provider.provider);
  const text = normalize([provider.provider, provider.description].join(" "));
  let score = 0;

  if (normalizedName === normalizedQuery) {
    score += 100;
  }
  if (normalizedName.includes(normalizedQuery)) {
    score += 50;
  }
  if (text.includes(normalizedQuery)) {
    score += 25;
  }

  for (const term of normalizedQuery.split(/\s+/).filter(Boolean)) {
    if (normalizedName.includes(term)) {
      score += 12;
    }
    if (text.includes(term)) {
      score += 4;
    }
  }

  return score;
}

function searchMcpCatalog(
  tools: ManagedMcpToolDescriptor[],
  query: string,
): ManagedMcpToolDescriptor[] {
  if (!normalize(query)) {
    return [...tools].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  return tools
    .map((toolDef): RankedTool => ({
      tool: toolDef,
      score: scoreTool(toolDef, query),
    }))
    .filter((ranked) => ranked.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      return left.tool.name.localeCompare(right.tool.name);
    })
    .map((ranked) => ranked.tool);
}

function searchProviderCatalog(
  providers: ProviderSummary[],
  query: string,
): ProviderSummary[] {
  const sorted = [...providers].sort((left, right) =>
    left.provider.localeCompare(right.provider),
  );
  if (!normalize(query)) {
    return sorted;
  }

  return sorted
    .map((provider): RankedProvider => ({
      provider,
      score: scoreProvider(provider, query),
    }))
    .filter((ranked) => ranked.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      return left.provider.provider.localeCompare(right.provider.provider);
    })
    .map((ranked) => ranked.provider);
}

function unknownProviderSuggestions(
  mcpToolManager: SearchMcpToolManager,
  provider: string,
  activeToolCount: number,
): ProviderSummary[] {
  if (activeToolCount > 0) {
    return [];
  }
  const configured = mcpToolManager.getAvailableProviderCatalog();
  if (configured.some((candidate) => candidate.provider === provider)) {
    return [];
  }
  const matches = searchProviderCatalog(configured, provider);
  return matches.length > 0 ? matches : searchProviderCatalog(configured, "");
}

function renderSearchMcpToolsDescription(providers: ProviderSummary[]): string {
  return [
    `List or search MCP providers and active MCP tools. When provider is supplied and not yet active, the runtime connects to it on demand. Without provider, returns active tools plus matching configured providers without connecting. The first result of a query has its full input_schema. ${PARAMS_PREVIEW_HINT} Use when choosing a provider tool or when callMcpTool arguments are unclear.`,
    "Configured providers:",
    ...providers.map(
      (entry) =>
        `- ${entry.provider}: ${summarizeModelVisibleDescription(entry.description)}`,
    ),
  ].join("\n");
}

/** @runBuilt searchMcpTools */
/*
 * TODO(dcramer): Fold MCP discovery into searchTools once the shared catalog
 * can connect a selected provider and return its full tool schemas.
 */
export function createSearchMcpToolsTool(
  mcpToolManager: SearchMcpToolManager,
  state: Pick<ToolState, "setOperationResult">,
) {
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    },
    description: renderSearchMcpToolsDescription(
      mcpToolManager.getAvailableProviderCatalog(),
    ),
    inputSchema: z
      .object({
        query: z
          .string()
          .min(1)
          .describe(
            "Optional search terms describing the MCP tool or arguments needed.",
          )
          .optional(),
        provider: z
          .string()
          .min(1)
          .describe(
            "Optional provider name to list or search within. If configured but not yet connected, the runtime activates it on demand.",
          )
          .optional(),
        intent: z
          .string()
          .min(1)
          .describe(
            'Required with provider. A short purpose to show the user if this call needs them to connect their account, for example "search Notion for the Q3 offsite doc".',
          )
          .optional(),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(MAX_RESULTS)
          .describe("Maximum matching tool descriptors to return.")
          .optional(),
      })
      .strict()
      .refine((input) => !input.provider || Boolean(input.intent), {
        message: "Pass intent with provider.",
        path: ["intent"],
      }),
    outputSchema: searchMcpToolsOutputSchema,
    privateTraceResult: (result) => ({
      total_active_tools: result.total_active_tools,
      returned_tools: result.returned_tools,
      execution_tool: result.execution_tool,
      available_providers: result.available_providers,
      tools: result.tools,
    }),
    execute: async ({ query, provider, intent, max_results }) => {
      if (provider) {
        await mcpToolManager.activateProvider(
          provider,
          intent ? { intent } : undefined,
        );
        if (mcpToolManager.isAuthorizationPending(provider)) {
          throw mcpAuthRequired(provider);
        }
      }
      const catalog = mcpToolManager.getActiveToolCatalog(
        provider ? { provider } : {},
      );
      const maxResults = max_results ?? DEFAULT_MAX_RESULTS;
      const matches = searchMcpCatalog(catalog, query ?? "").slice(
        0,
        maxResults,
      );
      const schemaTool = query?.trim() ? matches[0] : undefined;
      if (schemaTool) {
        await state.setOperationResult(
          mcpSchemaDisclosureKey(schemaTool.name),
          true,
        );
      }
      const providers = provider
        ? unknownProviderSuggestions(
            mcpToolManager,
            provider,
            catalog.length,
          ).slice(0, maxResults)
        : searchProviderCatalog(
            mcpToolManager.getAvailableProviderCatalog(),
            query ?? "",
          ).slice(0, maxResults);
      return {
        query: query ?? null,
        provider: provider ?? null,
        total_active_tools: catalog.length,
        returned_tools: matches.length,
        execution_tool: "callMcpTool" as const,
        available_providers: providers,
        tools: matches.map((toolDef) =>
          toExposedToolSummary(toolDef, toolDef === schemaTool),
        ),
      };
    },
  });
}
