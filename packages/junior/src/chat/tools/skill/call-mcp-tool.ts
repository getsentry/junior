import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import { setSpanAttributes } from "@/chat/logging";
import { McpToolError, McpToolResultError } from "@/chat/mcp/errors";
import type {
  ManagedMcpTool,
  McpAuthorizationContext,
} from "@/chat/mcp/tool-manager";
import { parseMcpProviderFromToolName } from "@/chat/mcp/tool-name";
import * as z from "zod";
import { nestedArgumentsErrorMap } from "@/chat/tool-support/dispatcher-envelope";
import { mcpSchemaDisclosureKey } from "@/chat/tool-support/skill/mcp-tool-summary";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

const MISSING_TOOL_NAME_ERROR = "callMcpTool requires an MCP tool_name";

interface CallMcpToolManager {
  activateProvider(
    provider: string,
    authorizationContext?: McpAuthorizationContext,
  ): Promise<boolean>;
  getAvailableProviderCatalog(): Array<{ provider: string; active: boolean }>;
  getResolvedActiveTools(): ManagedMcpTool[];
}

const AUTHORIZATION_PENDING = "Authorization pending.";

function activeProviderNames(tools: ManagedMcpTool[]): string[] {
  return [...new Set(tools.map((toolDef) => toolDef.provider))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function sortedNames(names: string[]): string {
  return [...names].sort((a, b) => a.localeCompare(b)).join(", ");
}

function missingToolMessage(
  toolName: string,
  provider: string | undefined,
  providerTools: ManagedMcpTool[],
  mcpToolManager: CallMcpToolManager,
): string {
  const configured = mcpToolManager
    .getAvailableProviderCatalog()
    .map((entry) => entry.provider);
  if (provider && configured.includes(provider)) {
    const names = sortedNames(providerTools.map((candidate) => candidate.name));
    return `MCP provider ${provider} has no tool ${toolName}. Its tools: ${names || "none"}.`;
  }
  return `Unknown MCP tool: ${toolName}. Names have the form mcp__<provider>__<tool>. Configured providers: ${sortedNames(configured) || "none"}.`;
}

/**
 * Whether `args` break the tool's input schema. Only an error result runs
 * this, to tell argument errors apart, so a schema that does not compile
 * counts as no argument error.
 */
function breaksInputSchema(
  schema: Record<string, unknown>,
  args: Record<string, unknown>,
): boolean {
  let validate;
  try {
    validate = new AjvJsonSchemaValidator().getValidator(schema);
  } catch {
    return false;
  }
  return !validate(args).valid;
}

/**
 * Activate the provider that `toolName` names when it is configured but not
 * active, so a call needs no search first. Its raw tool name goes to the
 * sign-in request. Returns false when the provider
 * now waits for the person's sign-in.
 */
async function activateNamedProvider(
  mcpToolManager: CallMcpToolManager,
  toolName: string,
  provider: string | undefined,
  intent: string | undefined,
): Promise<boolean> {
  const entry = mcpToolManager
    .getAvailableProviderCatalog()
    .find((candidate) => candidate.provider === provider);
  if (!provider || !entry || entry.active) {
    return true;
  }
  await mcpToolManager.activateProvider(provider, {
    toolName: toolName.slice(`mcp__${provider}__`.length),
    ...(intent ? { intent } : undefined),
  });
  // A configured provider that is still not active waits for a sign-in:
  // activation throws on every other failure.
  return mcpToolManager
    .getAvailableProviderCatalog()
    .some((candidate) => candidate.provider === provider && candidate.active);
}

// TODO(dcramer): Fold MCP execution into executeTool once searchTools can
// disclose MCP tool schemas and the execution catalog keeps them active.
/**
 * Create the stable dispatcher for active MCP provider tools.
 *
 * @runBuilt callMcpTool
 */
export function createCallMcpToolTool(
  mcpToolManager: CallMcpToolManager,
  state: Pick<ToolState, "getOperationResult">,
) {
  return zodTool({
    approvalMode: "auto",
    annotations: {
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Call an MCP tool by its exact name and return its result. Connects the provider of the tool when it is not active. An unknown name returns the tool names of its provider, and an argument error includes the input schema of the tool. Use searchMcpTools to discover tool names and schemas. Authorization is handled by the runtime when required.",
    inputSchema: z
      .object(
        {
          tool_name: z
            .string({ error: MISSING_TOOL_NAME_ERROR })
            .min(1, { error: MISSING_TOOL_NAME_ERROR })
            .describe(
              "Exact MCP tool name, mcp__<provider>__<tool>, as searchMcpTools returns it.",
            ),
          arguments: z
            .record(z.string(), z.unknown(), {
              error: "callMcpTool arguments must be an object when provided",
            })
            .describe(
              'Arguments matching the disclosed MCP tool schema, for example { "query": "..." } when searchMcpTools shows query is required. Omit only when the discovered tool has no arguments.',
            )
            .optional(),
          intent: z
            .string()
            .min(1)
            .describe(
              'Optional short purpose to show the user if this call needs them to connect their account, for example "search Notion for the Q3 offsite doc".',
            )
            .optional(),
        },
        { error: nestedArgumentsErrorMap("callMcpTool MCP") },
      )
      .strict(),
    resolveApprovalMetadata: ({ tool_name }) => {
      const activeTool = mcpToolManager
        .getResolvedActiveTools()
        .find((candidate) => candidate.name === tool_name);
      if (!activeTool) {
        return undefined;
      }
      return {
        ...(activeTool.annotations
          ? { serverHints: activeTool.annotations }
          : undefined),
        description: activeTool.description,
        name: tool_name,
        ...(activeTool.skipReview ? { skipReview: true } : undefined),
        source: {
          id: activeTool.provider,
          description: `MCP provider ${activeTool.provider}`,
        },
      };
    },
    outputSchema: z.object({
      result: z
        .unknown()
        .describe(
          "The MCP tool's structured content, or its text content when it has none.",
        ),
      objectCards: z.array(ownedObjectAnnotationSchema),
    }),
    execute: async (input, options) => {
      const { tool_name, intent } = input;
      const provider = parseMcpProviderFromToolName(tool_name);
      const ready = await activateNamedProvider(
        mcpToolManager,
        tool_name,
        provider,
        intent,
      );
      if (!ready) {
        // The Turn waits for the sign-in, which replaces this result.
        return {
          content: [{ type: "text" as const, text: AUTHORIZATION_PENDING }],
          details: { result: AUTHORIZATION_PENDING, objectCards: [] },
        };
      }
      const activeTools = mcpToolManager.getResolvedActiveTools();
      const mcpTool = activeTools.find(
        (candidate) => candidate.name === tool_name,
      );
      if (!mcpTool) {
        const providerTools = provider
          ? activeTools.filter((candidate) => candidate.provider === provider)
          : [];
        setSpanAttributes({
          "app.mcp.requested_tool_name": tool_name,
          ...(provider
            ? { "app.mcp.requested_provider": provider }
            : undefined),
          "app.mcp.active_provider_names": activeProviderNames(activeTools),
          "app.mcp.active_tool_count": activeTools.length,
          ...(provider
            ? {
                "app.mcp.matching_provider_tool_count": providerTools.length,
                "app.mcp.matching_provider_tool_names": providerTools
                  .map((candidate) => candidate.name)
                  .sort((a, b) => a.localeCompare(b)),
              }
            : undefined),
        });
        throw new McpToolError(
          missingToolMessage(
            tool_name,
            provider,
            providerTools,
            mcpToolManager,
          ),
        );
      }
      // 1 when no search in this Turn returned the tool's full schema, such
      // as a call from a `params` preview. A number, so `avg` is the share.
      setSpanAttributes({
        "app.mcp.call.schema_missing":
          state.getOperationResult(mcpSchemaDisclosureKey(tool_name)) === true
            ? 0
            : 1,
      });
      const args = input.arguments ?? {};
      const result = await mcpTool
        .execute(args, {
          ...(intent ? { authorizationIntent: intent } : undefined),
          conversationPrivacy: options?.conversationPrivacy ?? "private",
          ...(options?.signal ? { signal: options.signal } : undefined),
          ...(options?.toolCallId
            ? { toolCallId: options.toolCallId }
            : undefined),
        })
        .catch((error: unknown) => {
          // The call may not follow a search, so an argument error carries
          // the schema that the model has not seen.
          if (
            error instanceof McpToolResultError &&
            breaksInputSchema(mcpTool.parameters, args)
          ) {
            throw new McpToolError(
              `${error.message}\n\nInput schema of ${tool_name}: ${JSON.stringify(mcpTool.parameters)}`,
            );
          }
          throw error;
        });
      // Scripts get `details`, so it carries the MCP result. The result is
      // nested, so provider data cannot set fields that the runtime reads,
      // such as `objectCards`.
      return {
        content: result.content,
        details: {
          result:
            result.structuredContent ??
            result.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n"),
          objectCards: result.cards ?? [],
        },
      };
    },
  });
}
