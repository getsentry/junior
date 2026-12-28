import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type {
  ManagedMcpToolDescriptor,
  McpAuthorizationContext,
} from "@/chat/mcp/tool-manager";
import { mcpAuthRequired } from "@/chat/credentials/auth-pause";
import {
  type CapabilityEntry,
  type McpProviderSummary,
  mcpSourceId,
  mcpToolEntries,
} from "@/chat/tool-runtime/capability-pool";
import * as z from "zod";
import { setSpanAttributes } from "@/chat/logging";
import {
  catalogToolEntry,
  listCapabilities,
  PARAMS_PREVIEW_HINT,
  summarizeModelVisibleDescription,
} from "@/chat/tool-runtime/catalog-search";
import {
  capabilityLabel,
  type CapabilityMatches,
  findCapabilities,
} from "@/chat/tool-runtime/catalog-search-decision";
import type { ThreadModelCost } from "@/chat/core-model";
import { mcpSchemaDisclosureKey } from "@/chat/tool-runtime/mcp-tool-summary";
import { isShownInContext } from "@/chat/tool-runtime/shown-search-results";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import type { ToolState } from "@/chat/tool-runtime/types";
import { zodTool } from "@/chat/tool-support/zod-tool";
import type { PiMessage } from "@/core/model/pi-messages";

const DEFAULT_MAX_RESULTS = 5;
const MAX_RESULTS = 20;

const NO_MATCH_NOTE =
  "Nothing fits this query. Try other words, or search with only source to list what it has.";
const CLOSEST_NOTE =
  "Nothing clearly fits this query. These results are the closest. Use one only if its description says that it does what you need. If none does, try other words, or search with only source to list what it has.";

const IN_CONTEXT_NOTE =
  "An earlier searchTools result in this conversation shows each in_context entry.";

const searchToolsSourceSchema = z
  .object({
    id: z.string(),
    description: z.string(),
  })
  .strict();

const inContextResultSchema = z
  .object({ id: z.string(), in_context: z.literal(true) })
  .strict();

const searchToolsResultSchema = z.discriminatedUnion("execution_tool", [
  z
    .object({
      id: z.string(),
      execution_tool: z.literal("executeTool"),
      tool_name: z.string(),
      description: z.string(),
      source: z.string().optional(),
      input_schema: z.unknown().optional(),
      params: z.string().optional(),
      call_notes: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      id: z.string(),
      execution_tool: z.literal("loadSkill"),
      skill_name: z.string(),
      description: z.string(),
    })
    .strict(),
  z
    .object({
      id: z.string(),
      execution_tool: z.literal("searchTools"),
      source: z.string(),
      description: z.string(),
    })
    .strict(),
]);

const searchToolsOutputSchema = juniorToolOutputSchema
  .extend({
    query: z.string().nullable(),
    source: z.string().nullable(),
    sources: z.array(searchToolsSourceSchema),
    total_entries: z.number().int().nonnegative(),
    total_eligible: z.number().int().nonnegative(),
    total_matches: z.number().int().nonnegative(),
    returned: z.number().int().nonnegative(),
    results: z.array(z.union([inContextResultSchema, searchToolsResultSchema])),
    note: z.string().optional(),
  })
  .strict();

interface SourceSummary {
  id: string;
  description: string;
}

function sourceSummaries(entries: CapabilityEntry[]): SourceSummary[] {
  const sources = new Map<string, SourceSummary>();
  for (const { definition } of entries) {
    if (!definition.source) {
      continue;
    }
    sources.set(definition.source.id, {
      id: definition.source.id,
      description: summarizeModelVisibleDescription(
        definition.source.description,
      ),
    });
  }
  return [...sources.values()].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
}

function isMcpSource(source: string | null | undefined): boolean {
  return source?.startsWith(mcpSourceId("")) ?? false;
}

function searchResult(
  { id, kind, name, definition }: CapabilityEntry,
  include: { source: boolean; schema: boolean },
): z.infer<typeof searchToolsResultSchema> {
  switch (kind) {
    case "skill":
      return {
        id,
        execution_tool: "loadSkill",
        skill_name: name,
        description: definition.description,
      };
    case "mcp":
      return {
        id,
        execution_tool: "searchTools",
        source: id,
        description: summarizeModelVisibleDescription(definition.description),
      };
    case "tool":
      return {
        id,
        execution_tool: "executeTool",
        ...catalogToolEntry(name, definition, include),
        ...(include.schema && isMcpSource(definition.source?.id)
          ? { description: definition.description }
          : undefined),
      };
  }
}

function renderSearchToolsDescription(knownSources: SourceSummary[]): string {
  const intro = `Search deferred tools, skills, and MCP providers, grouped by source. List a source, or search with a query. Pass a result to its execution_tool. A source that starts with mcp: is an MCP provider: search it to connect and find its tools. The first tool that a query finds has its full input_schema. ${PARAMS_PREVIEW_HINT}`;
  if (knownSources.length === 0) {
    return intro;
  }
  return [
    intro,
    "Available sources:",
    ...knownSources
      .filter(({ id }) => !isMcpSource(id))
      .map((source) => `- ${source.id}: ${source.description}`),
    ...(knownSources.some(({ id }) => isMcpSource(id))
      ? ["- mcp: MCP providers. List it to see each one."]
      : []),
  ].join("\n");
}

interface McpSearch {
  manager: {
    activateProvider(
      provider: string,
      authorizationContext?: McpAuthorizationContext,
    ): Promise<boolean>;
    getActiveToolCatalog(options: {
      provider: string;
    }): ManagedMcpToolDescriptor[];
    getAvailableProviderCatalog(): McpProviderSummary[];
    isAuthorizationPending(provider: string): boolean;
  };
  state: Pick<ToolState, "setOperationResult">;
}

async function providerEntries(
  { manager }: McpSearch,
  source: string | null,
  intent: string | undefined,
): Promise<CapabilityEntry[] | undefined> {
  const providers = manager.getAvailableProviderCatalog();
  const provider = providers.find(
    (candidate) => mcpSourceId(candidate.provider) === source,
  )?.provider;
  if (!provider) return undefined;
  await manager.activateProvider(provider, intent ? { intent } : undefined);
  if (manager.isAuthorizationPending(provider)) {
    throw mcpAuthRequired(provider);
  }
  return mcpToolEntries(manager.getActiveToolCatalog({ provider }), providers);
}

/** @runBuilt searchTools */
export function createSearchToolsTool(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
  pool: CapabilityEntry[],
  cost: ThreadModelCost,
  {
    history = [],
    mcp,
  }: { history?: readonly PiMessage[]; mcp?: McpSearch } = {},
) {
  const knownSources = sourceSummaries(pool);
  return zodTool({
    description: renderSearchToolsDescription(knownSources),
    exposure: "direct",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    },
    inputSchema: z
      .object({
        query: z
          .string()
          .nullable()
          .describe(
            "Optional search terms describing the action, owner, or arguments needed. Empty string lists all.",
          )
          .optional(),
        source: z
          .string()
          .nullable()
          .describe(
            "Optional source id to search within. The source of a plugin has its tools, skills, and MCP provider. mcp:<provider> connects to that provider and has its tools.",
          )
          .optional(),
        intent: z
          .string()
          .min(1)
          .nullable()
          .describe(
            'Required with an mcp: source. A short purpose to show the user if this call needs them to connect their account, for example "search Notion for the Q3 offsite doc".',
          )
          .optional(),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(MAX_RESULTS)
          .nullable()
          .describe("Maximum results to return.")
          .optional(),
      })
      .strict()
      .refine(({ source, intent }) => !isMcpSource(source) || Boolean(intent), {
        message: "Pass intent with an mcp: source.",
        path: ["intent"],
      }),
    outputSchema: searchToolsOutputSchema,
    privateTraceResult: ({ results }) => ({ results }),
    execute: async ({ query, source, intent, max_results }, { signal }) => {
      const maxResults = max_results ?? DEFAULT_MAX_RESULTS;
      const requestedSource = source ?? null;
      const entries =
        (mcp &&
          (await providerEntries(mcp, requestedSource, intent ?? undefined))) ??
        pool;
      const eligible = listCapabilities(entries, requestedSource);
      const sourceExists =
        requestedSource === null ||
        eligible.length > 0 ||
        knownSources.some(({ id }) => id === requestedSource);
      const hasQuery = Boolean(query?.trim());
      const search: CapabilityMatches = !sourceExists
        ? { matches: [] }
        : hasQuery
          ? await findCapabilities(app, {
              cost,
              pool: entries,
              query: query!,
              signal,
              source: requestedSource,
            })
          : { matches: eligible };
      const allMatches = search.matches;
      const matches = allMatches.slice(0, maxResults);
      setSpanAttributes({
        "app.tool_search.rerank.ran": hasQuery
          ? search.decision !== undefined
          : undefined,
        "app.tool_search.query.exact_tool_name":
          search.exactMatch && capabilityLabel(search.exactMatch),
        "app.tool_search.source": sourceExists
          ? (requestedSource ?? undefined)
          : undefined,
        "app.tool_search.total_matches": allMatches.length,
        "app.tool_search.result.tool_names": hasQuery
          ? matches.map(capabilityLabel)
          : undefined,
      });
      const sources =
        sourceExists && hasQuery && requestedSource === null
          ? sourceSummaries(matches)
          : sourceExists && requestedSource !== null
            ? sourceSummaries(eligible)
            : knownSources;
      const schemaTool = hasQuery
        ? matches.find(({ kind }) => kind === "tool")
        : undefined;
      if (mcp && schemaTool && isMcpSource(schemaTool.definition.source?.id)) {
        await mcp.state.setOperationResult(
          mcpSchemaDisclosureKey(schemaTool.name),
          true,
        );
      }
      const results = matches.map((entry) => {
        const source = requestedSource === null;
        const result = searchResult(entry, {
          source,
          schema: entry === schemaTool,
        });
        const full = searchResult(entry, { source, schema: true });
        return isShownInContext(history, entry.id, [result, full])
          ? { id: entry.id, in_context: true as const }
          : result;
      });
      const notes = [
        allMatches.length === 0 && hasQuery ? NO_MATCH_NOTE : undefined,
        allMatches.length > 0 && search.decision === "none"
          ? CLOSEST_NOTE
          : undefined,
        results.some((result) => "in_context" in result)
          ? IN_CONTEXT_NOTE
          : undefined,
      ].filter((note) => note !== undefined);
      return {
        query: query ?? null,
        source: requestedSource,
        sources,
        total_entries: entries.length,
        total_eligible: eligible.length,
        total_matches: allMatches.length,
        returned: results.length,
        results,
        ...(notes.length > 0 ? { note: notes.join(" ") } : undefined),
      };
    },
  });
}
