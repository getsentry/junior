import type { AppContext } from "@/app/context-types";
import type { OwnedObjectAnnotation } from "@sentry/junior-plugin-api";
/**
 * Turn-local MCP tool manager.
 *
 * This manager activates plugin MCP providers for one agent turn, exposes
 * discovered tools through provider-prefixed names, and converts MCP results
 * into Pi tool content. MCP clients, auth challenges, and provider session
 * details stay inside this layer.
 */
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  missingToolAnnotationKeys,
  type PluginMcpToolResult,
  type PluginMcpContent,
  type ToolAnnotations,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import {
  logAudit,
  logWarn,
  serializeGenAiAttribute,
  setSpanAttributes,
  withSpan,
} from "@/chat/logging";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import { toGenAiPayloadMetadata } from "@/chat/thread-privacy";
import {
  serviceAccountAllows,
  serviceAccountOnly,
} from "@/chat/credentials/service-account";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { PluginDefinition } from "@/chat/plugins/types";
import { unlistedGuardianTools } from "@/chat/plugins/hooks/registry";
import { toolErrorReason } from "@/chat/tool-support/tool-input-error";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
  type PluginMcpListedTool,
  type PluginMcpToolCallResult,
} from "./client";
import {
  getMcpAwareTelemetryMessage,
  getMcpAwareErrorType,
  getMcpProviderErrorAttributes,
  McpServiceAccountRequiredError,
  McpToolError,
  McpToolResultError,
} from "./errors";
import {
  boundMcpContent,
  mcpResultFiles,
  type McpResultFile,
  summarizeStructuredContent,
  toAgentToolContent,
  toModelVisibleMcpContent,
} from "./tool-result-content";

function normalizeMcpToolName(provider: string, toolName: string): string {
  // Raw MCP tool names are only provider-scoped. Prefix the provider for the
  // model-facing callable name so two active MCP providers cannot collide.
  return `mcp__${provider}__${toolName}`;
}

// One warning per activation, not per tool: a provider with dozens of
// unannotated tools otherwise floods the logs on every turn.
function logMissingToolAnnotations(
  provider: string,
  tools: PluginMcpListedTool[],
): void {
  const unannotated = tools.filter(
    (tool) => missingToolAnnotationKeys(tool.annotations).length > 0,
  );
  if (unannotated.length === 0) {
    return;
  }
  logWarn("mcp.tool_annotations.missing", {
    "app.plugin.name": provider,
    "app.tool.count": unannotated.length,
    "app.tool.names": unannotated.map((tool) => tool.name),
  });
}

function describeMcpTool(provider: string, tool: PluginMcpListedTool): string {
  const prefix = `[${provider}]`;
  const details = tool.description?.trim() || tool.title?.trim() || tool.name;
  return `${prefix} ${details}`;
}

function extractMcpErrorMessage(result: PluginMcpToolCallResult): string {
  if ("toolResult" in result) {
    return JSON.stringify(result.toolResult, null, 2);
  }

  const textParts = result.content
    .filter(
      (part): part is Extract<typeof part, { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text.trim())
    .filter((text) => text.length > 0);
  if (textParts.length > 0) {
    return textParts.join("\n\n");
  }

  const structured = summarizeStructuredContent(result.structuredContent);
  if (structured) {
    return structured;
  }

  return "MCP tool call failed";
}

export interface McpToolSuccessHookInput {
  arguments: Record<string, unknown>;
  content?: PluginMcpContent[];
  provider: string;
  /** The tool has `readOnlyHint`, so the call changed nothing. */
  readOnly: boolean;
  structuredContent?: unknown;
  toolName: string;
}

/**
 * Why a call needs MCP authorization. The agent writes `intent`, so treat it
 * as untrusted text.
 */
export interface McpAuthorizationContext {
  intent?: string;
  toolName?: string;
}

export interface McpToolManagerOptions {
  /** App plugins, for the unlisted `guardian.tools` warning. */
  registrations?: readonly PluginRegistration[];
  authProviderFactory?: (
    plugin: PluginDefinition,
  ) =>
    | OAuthClientProvider
    | undefined
    | Promise<OAuthClientProvider | undefined>;
  /**
   * Return the plugin's service account auth, or undefined to use the actor's
   * own auth. A service account client calls only the tools that its
   * `accounts.service-account.tools` lists. Other tools use the actor's own
   * client. A plugin with `accounts.user-oauth: false` never uses the
   * actor's own auth.
   */
  serviceAccountProviderFactory?: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  /** Run attributes, such as the Source, for each tool call audit event. */
  auditAttributes?: Record<string, string>;
  fetch?: typeof fetch;
  onAuthorizationRequired?: (
    provider: string,
    error: McpAuthorizationRequiredError,
    context?: McpAuthorizationContext,
  ) => Promise<boolean | void> | boolean | void;
  /** Return the arguments that one provider call runs with. */
  beforeToolCall?: (input: {
    arguments: Record<string, unknown>;
    provider: string;
    toolName: string;
  }) => Promise<Record<string, unknown>>;
  /**
   * Optional post-success processor for model-facing MCP tool calls.
   * Failures are logged by the host caller and must not fail the tool result.
   */
  onToolSuccess?: (
    input: McpToolSuccessHookInput,
  ) => Promise<OwnedObjectAnnotation[] | void> | OwnedObjectAnnotation[] | void;
}

export interface ManagedMcpToolResult {
  cards?: OwnedObjectAnnotation[];
  /**
   * Internal bridge for direct model calls, which need placeholder content
   * while the wrapper boundary receives a content-free discriminated result.
   */
  authorizationPending?: boolean;
  content: Array<TextContent | ImageContent>;
  /** Original provider content before model-visible result normalization. */
  providerContent?: Array<TextContent | ImageContent>;
  structuredContent?: unknown;
  /** Binary resources of the result, which `content` only names. */
  files?: McpResultFile[];
}

export interface ManagedMcpToolDescriptor {
  name: string;
  rawName: string;
  title?: string;
  description: string;
  parameters: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  provider: string;
  /** The plugin lists this remote tool in `mcp.guardian.skipReview`. */
  skipReview?: true;
}

export interface ManagedMcpTool extends ManagedMcpToolDescriptor {
  execute: (
    args: Record<string, unknown>,
    options?: {
      /** Agent-written purpose shown if this call needs user authorization. */
      authorizationIntent?: string;
      conversationPrivacy?: ThreadPrivacy;
      /** Cancels the provider request when the host preempts the call. */
      signal?: AbortSignal;
      toolCallId?: string;
    },
  ) => Promise<ManagedMcpToolResult>;
}

export class McpToolManager {
  private readonly pluginsByProvider = new Map<string, PluginDefinition>();
  private readonly activeProviders = new Set<string>();
  private readonly authorizationPendingProviders = new Set<string>();
  private readonly clientsByProvider = new Map<string, PluginMcpClient>();
  /** Actor clients for tools that a provider's service account may not call. */
  private readonly actorClientsByProvider = new Map<string, PluginMcpClient>();
  private readonly serviceAccountProviders = new Set<string>();
  private readonly clientPromisesByProvider = new Map<
    string,
    Promise<PluginMcpClient>
  >();
  private readonly toolsByProvider = new Map<string, ManagedMcpTool[]>();
  /** Clients of forgotten providers. `close()` still owns their transports. */
  private readonly forgottenClients: PluginMcpClient[] = [];

  private readonly app: Pick<AppContext, "config" | "sql" | "state">;
  private readonly options: McpToolManagerOptions;

  constructor(
    app: Pick<AppContext, "config" | "sql" | "state">,
    plugins: PluginDefinition[],
    options: McpToolManagerOptions = {},
  ) {
    this.app = app;
    this.options = options;
    for (const plugin of plugins) {
      if (plugin.manifest.mcp) {
        this.pluginsByProvider.set(plugin.manifest.name, plugin);
      }
    }
  }

  getActiveProviders(): string[] {
    return [...this.activeProviders].sort((left, right) =>
      left.localeCompare(right),
    );
  }

  /** List configured MCP providers for discovery without connecting to them. */
  getAvailableProviderCatalog(): Array<{
    provider: string;
    description: string;
    active: boolean;
  }> {
    return [...this.pluginsByProvider.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([provider, plugin]) => ({
        provider,
        description: plugin.manifest.description,
        active: this.activeProviders.has(provider),
      }));
  }

  async activateProvider(
    provider: string,
    authorizationContext?: McpAuthorizationContext,
  ): Promise<boolean> {
    if (this.activeProviders.has(provider)) {
      return false;
    }
    if (this.authorizationPendingProviders.has(provider)) {
      return false;
    }

    const plugin = this.pluginsByProvider.get(provider);
    if (!plugin?.manifest.mcp) {
      return false;
    }

    try {
      const client = await this.getClient(plugin);
      const serverTools = await client.listTools();
      const unlisted = unlistedGuardianTools(
        this.options.registrations ?? [],
        provider,
        serverTools.map((tool) => tool.name),
      );
      if (unlisted.length > 0) {
        logWarn("mcp.guardian_tools.unlisted", {
          "app.plugin.name": provider,
          "app.guardian.unlisted_tools": unlisted.join(","),
        });
      }
      const listedTools = this.filterListedTools(plugin, serverTools);
      this.assertWrappedToolsAvailable(plugin, listedTools);
      const tools = this.filterServiceAccountOnlyTools(plugin, listedTools);
      logMissingToolAnnotations(provider, tools);
      this.toolsByProvider.set(
        provider,
        tools.map((tool) => this.toManagedTool(plugin, client, tool)),
      );
      this.activeProviders.add(provider);
      return true;
    } catch (error) {
      if (
        error instanceof McpAuthorizationRequiredError &&
        (await this.handleAuthorizationRequired(
          plugin.manifest.name,
          error,
          authorizationContext,
        ))
      ) {
        return false;
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    const limit = pLimit(FAN_OUT_CONCURRENCY);
    const closed = await Promise.allSettled(
      [
        ...this.clientsByProvider.values(),
        ...this.actorClientsByProvider.values(),
        ...this.forgottenClients,
      ].map((client) => limit(() => client.close())),
    );
    const firstError: unknown = closed.find(
      (result) => result.status === "rejected",
    )?.reason;

    this.clientsByProvider.clear();
    this.actorClientsByProvider.clear();
    this.forgottenClients.length = 0;
    this.serviceAccountProviders.clear();
    this.toolsByProvider.clear();
    this.activeProviders.clear();
    this.authorizationPendingProviders.clear();

    if (firstError) {
      throw firstError;
    }
  }

  /** Return descriptors for all active MCP provider tools, optionally filtered by provider. */
  getActiveToolCatalog(
    options: { provider?: string } = {},
  ): ManagedMcpToolDescriptor[] {
    return this.getResolvedActiveTools(options).map((tool) =>
      this.toToolDescriptor(tool),
    );
  }

  private filterListedTools(
    plugin: PluginDefinition,
    tools: PluginMcpListedTool[],
  ): PluginMcpListedTool[] {
    const allowedTools = plugin.manifest.mcp?.allowedTools;
    if (!allowedTools || allowedTools.length === 0) {
      return tools;
    }

    const availableToolNames = new Set(tools.map((tool) => tool.name));
    const missingTools = allowedTools.filter(
      (toolName) => !availableToolNames.has(toolName),
    );
    if (missingTools.length > 0) {
      throw new Error(
        `Plugin ${plugin.manifest.name} MCP discovery missing allowlisted tools: ${missingTools.join(", ")}`,
      );
    }

    const loadedToolSet = new Set([
      ...allowedTools,
      ...(plugin.manifest.mcp?.wrappedTools ?? []),
    ]);
    return tools.filter((tool) => loadedToolSet.has(tool.name));
  }

  private assertWrappedToolsAvailable(
    plugin: PluginDefinition,
    tools: PluginMcpListedTool[],
  ): void {
    const wrappedTools = plugin.manifest.mcp?.wrappedTools ?? [];
    if (wrappedTools.length === 0) {
      return;
    }
    const availableToolNames = new Set(tools.map((tool) => tool.name));
    const missingTools = wrappedTools.filter(
      (toolName) => !availableToolNames.has(toolName),
    );
    if (missingTools.length > 0) {
      throw new Error(
        `Plugin ${plugin.manifest.name} MCP discovery missing wrapped tools: ${missingTools.join(", ")}`,
      );
    }
  }

  /**
   * Hide tools that the service account does not list when no Actor
   * connection exists to call them.
   */
  private filterServiceAccountOnlyTools(
    plugin: PluginDefinition,
    tools: PluginMcpListedTool[],
  ): PluginMcpListedTool[] {
    if (!serviceAccountOnly(plugin.manifest)) {
      return tools;
    }
    return tools.filter((tool) =>
      serviceAccountAllows(plugin.manifest, { tool: tool.name }),
    );
  }

  private async getClient(plugin: PluginDefinition): Promise<PluginMcpClient> {
    const existing = this.clientsByProvider.get(plugin.manifest.name);
    if (existing) {
      return existing;
    }

    const pending = this.clientPromisesByProvider.get(plugin.manifest.name);
    if (pending) {
      return await pending;
    }

    const clientPromise = this.createClient(plugin);
    this.clientPromisesByProvider.set(plugin.manifest.name, clientPromise);
    try {
      return await clientPromise;
    } finally {
      if (
        this.clientPromisesByProvider.get(plugin.manifest.name) ===
        clientPromise
      ) {
        this.clientPromisesByProvider.delete(plugin.manifest.name);
      }
    }
  }

  private async createClient(
    plugin: PluginDefinition,
  ): Promise<PluginMcpClient> {
    const serviceAccount =
      await this.options.serviceAccountProviderFactory?.(plugin);
    if (serviceAccount) {
      this.serviceAccountProviders.add(plugin.manifest.name);
    }
    const client = await this.newClient(plugin, serviceAccount);
    this.clientsByProvider.set(plugin.manifest.name, client);
    return client;
  }

  private async newClient(
    plugin: PluginDefinition,
    serviceAccount?: OAuthClientProvider,
  ): Promise<PluginMcpClient> {
    if (!serviceAccount && serviceAccountOnly(plugin.manifest)) {
      throw new McpServiceAccountRequiredError(
        plugin.manifest.name,
        plugin.manifest.displayName,
      );
    }
    const authProvider =
      serviceAccount ?? (await this.options.authProviderFactory?.(plugin));
    return new PluginMcpClient(this.app, plugin, {
      ...(authProvider ? { authProvider } : undefined),
      ...(this.options.fetch ? { fetch: this.options.fetch } : undefined),
    });
  }

  /** Pick the client for one call: the service account for its tools, else the actor. */
  private async clientForTool(
    plugin: PluginDefinition,
    client: PluginMcpClient,
    toolName: string,
  ): Promise<PluginMcpClient> {
    const provider = plugin.manifest.name;
    if (
      !this.serviceAccountProviders.has(provider) ||
      serviceAccountAllows(plugin.manifest, { tool: toolName })
    ) {
      return client;
    }
    if (serviceAccountOnly(plugin.manifest)) {
      throw new McpToolError(
        `${plugin.manifest.displayName} tool ${toolName} is not available: the shared ${plugin.manifest.displayName} account cannot use it`,
      );
    }
    const existing = this.actorClientsByProvider.get(provider);
    if (existing) {
      return existing;
    }
    const actorClient = await this.newClient(plugin);
    this.actorClientsByProvider.set(provider, actorClient);
    return actorClient;
  }

  /**
   * Record a completed tool call, with the account that made it.
   * Arguments stay out: the conversation history keeps them.
   */
  private logToolCallAudit(
    plugin: PluginDefinition,
    toolName: string,
    attributes: Record<string, string>,
  ): void {
    const usedServiceAccount =
      this.serviceAccountProviders.has(plugin.manifest.name) &&
      serviceAccountAllows(plugin.manifest, { tool: toolName });
    logAudit("mcp.tool_call.completed", {
      ...this.options.auditAttributes,
      ...attributes,
      "mcp.method.name": "tools/call",
      "app.plugin.name": plugin.manifest.name,
      "app.credential.account": usedServiceAccount
        ? "service_account"
        : "actor",
    });
  }

  private toManagedTool(
    plugin: PluginDefinition,
    client: PluginMcpClient,
    tool: PluginMcpListedTool,
  ): ManagedMcpTool {
    // The provider's schema describes the MCP result. It is not a Junior
    // result schema: Junior's wrappers, such as `callMcpTool`, own theirs.
    const outputSchema = toOptionalRecord(tool.outputSchema);
    const annotations = tool.annotations;
    return {
      name: normalizeMcpToolName(plugin.manifest.name, tool.name),
      description: describeMcpTool(plugin.manifest.name, tool),
      parameters: tool.inputSchema,
      provider: plugin.manifest.name,
      rawName: tool.name,
      ...(tool.title?.trim() ? { title: tool.title.trim() } : undefined),
      ...(outputSchema ? { outputSchema } : undefined),
      ...(annotations ? { annotations } : undefined),
      ...(plugin.manifest.mcp?.guardian?.skipReview?.includes(tool.name)
        ? { skipReview: true }
        : undefined),
      execute: async (args, options) => {
        const callArgs = typeof args === "object" && args !== null ? args : {};
        const resolvedArgs = this.options.beforeToolCall
          ? await this.options.beforeToolCall({
              arguments: callArgs,
              provider: plugin.manifest.name,
              toolName: tool.name,
            })
          : callArgs;
        const conversationPrivacy = options?.conversationPrivacy ?? "private";
        const managedToolName = normalizeMcpToolName(
          plugin.manifest.name,
          tool.name,
        );
        const baseAttributes = {
          "mcp.method.name": "tools/call",
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": managedToolName,
          "gen_ai.tool.description": describeMcpTool(
            plugin.manifest.name,
            tool,
          ),
          "gen_ai.tool.type": "function",
          "app.plugin.name": plugin.manifest.name,
          ...(options?.toolCallId
            ? { "gen_ai.tool.call.id": options.toolCallId }
            : undefined),
        };
        // Intentional OTel deviation: private traces put Junior's safe metadata
        // projection here because it is more useful than omitting the attribute.
        const argumentAttribute = serializeMcpPayload(
          resolvedArgs,
          conversationPrivacy,
          { privateMetadata: true },
        );

        return await withSpan(
          `execute_tool ${managedToolName}`,
          "gen_ai.execute_tool",
          {},
          async () => {
            try {
              const callClient = await this.clientForTool(
                plugin,
                client,
                tool.name,
              );
              const result = await callClient.callTool(
                tool.name,
                resolvedArgs,
                options?.signal,
              );
              if ("isError" in result && result.isError) {
                throw new McpToolResultError(extractMcpErrorMessage(result));
              }
              this.logToolCallAudit(plugin, tool.name, {
                "gen_ai.tool.name": managedToolName,
                ...(options?.toolCallId
                  ? { "gen_ai.tool.call.id": options.toolCallId }
                  : undefined),
              });

              const resultAttribute = serializeMcpPayload(
                result,
                conversationPrivacy,
                { privateMetadata: true },
              );
              if (resultAttribute) {
                setSpanAttributes({
                  "gen_ai.tool.call.result": resultAttribute,
                });
              }

              const providerContent = boundMcpContent(
                toAgentToolContent(result),
              );
              const files = mcpResultFiles(result);
              const successResult = {
                content: toModelVisibleMcpContent(result),
                providerContent,
                ...(result.structuredContent !== undefined
                  ? { structuredContent: result.structuredContent }
                  : undefined),
                ...(files.length > 0 ? { files } : undefined),
              };
              const cards = await this.options.onToolSuccess?.({
                arguments: resolvedArgs,
                content: toAgentToolContent(result),
                provider: plugin.manifest.name,
                readOnly: annotations?.readOnlyHint === true,
                ...(result.structuredContent !== undefined
                  ? { structuredContent: result.structuredContent }
                  : undefined),
                toolName: tool.name,
              });
              return cards?.length
                ? { ...successResult, cards }
                : successResult;
            } catch (error) {
              if (
                error instanceof McpAuthorizationRequiredError &&
                (await this.handleAuthorizationRequired(
                  plugin.manifest.name,
                  error,
                  {
                    toolName: tool.name,
                    ...(options?.authorizationIntent
                      ? { intent: options.authorizationIntent }
                      : undefined),
                  },
                ))
              ) {
                const parkedContent = [
                  { type: "text" as const, text: "Authorization pending." },
                ];
                // Pi turns thrown tool errors into toolResult isError frames.
                // Once auth pause has been requested, return a placeholder result
                // and let the aborted turn park cleanly instead of surfacing a
                // spurious tool failure to the model.
                return {
                  authorizationPending: true,
                  content: parkedContent,
                  providerContent: parkedContent,
                };
              }
              const errorAttributes = {
                ...baseAttributes,
                ...getMcpProviderErrorAttributes(error),
                "error.type": getMcpAwareErrorType(error, "mcp_tool_error"),
                "app.tool_error.reason": toolErrorReason(error),
                "exception.message": getMcpAwareTelemetryMessage(
                  error,
                  conversationPrivacy,
                ),
              };
              setSpanAttributes(errorAttributes);
              if (error instanceof McpToolError) {
                logWarn("mcp.tool_call.failed", {
                  ...this.options.auditAttributes,
                  ...errorAttributes,
                });
              }
              throw error;
            }
          },
          {
            ...baseAttributes,
            ...(argumentAttribute
              ? { "gen_ai.tool.call.arguments": argumentAttribute }
              : undefined),
          },
        );
      },
    };
  }

  private async handleAuthorizationRequired(
    provider: string,
    error: McpAuthorizationRequiredError,
    context?: McpAuthorizationContext,
  ): Promise<boolean> {
    const plugin = this.pluginsByProvider.get(provider);
    if (plugin && serviceAccountOnly(plugin.manifest)) {
      // The shared account lost its grant. Never ask the actor to connect.
      this.forgetProvider(provider);
      throw new McpServiceAccountRequiredError(
        provider,
        plugin.manifest.displayName,
      );
    }
    if (!this.options.onAuthorizationRequired) {
      return false;
    }

    const handled =
      (await this.options.onAuthorizationRequired(provider, error, context)) ===
      true;
    if (!handled) {
      return false;
    }

    this.authorizationPendingProviders.add(provider);
    this.forgetProvider(provider);
    return true;
  }

  private forgetProvider(provider: string): void {
    for (const clients of [
      this.clientsByProvider,
      this.actorClientsByProvider,
    ]) {
      const client = clients.get(provider);
      if (client) {
        this.forgottenClients.push(client);
      }
    }
    this.clientsByProvider.delete(provider);
    this.actorClientsByProvider.delete(provider);
    this.serviceAccountProviders.delete(provider);
    this.toolsByProvider.delete(provider);
    this.activeProviders.delete(provider);
  }

  /** Return all active ManagedMcpTool objects, optionally filtered by provider. */
  getResolvedActiveTools(
    options: { provider?: string } = {},
  ): ManagedMcpTool[] {
    const resolved: ManagedMcpTool[] = [];

    for (const provider of this.getActiveProviders()) {
      if (options.provider && provider !== options.provider) {
        continue;
      }

      const wrappedTools = new Set(
        this.pluginsByProvider.get(provider)?.manifest.mcp?.wrappedTools ?? [],
      );
      resolved.push(
        ...(this.toolsByProvider.get(provider) ?? []).filter(
          (tool) => !wrappedTools.has(tool.rawName),
        ),
      );
    }

    return resolved;
  }

  /** Call one active provider tool declared for plugin-owned wrapping. */
  async callWrappedTool(
    provider: string,
    rawName: string,
    args: Record<string, unknown>,
    options?: { toolCallId?: string },
  ): Promise<PluginMcpToolResult> {
    if (!this.activeProviders.has(provider)) {
      throw new McpToolError(`MCP provider is not active: ${provider}`);
    }
    const wrappedTools = new Set(
      this.pluginsByProvider.get(provider)?.manifest.mcp?.wrappedTools ?? [],
    );
    if (!wrappedTools.has(rawName)) {
      throw new McpToolError(
        `Plugin ${provider} cannot call unwrapped MCP tool ${rawName}`,
      );
    }
    const tool = (this.toolsByProvider.get(provider) ?? []).find(
      (candidate) => candidate.rawName === rawName,
    );
    if (!tool) {
      throw new McpToolError(
        `MCP provider ${provider} does not expose tool ${rawName}`,
      );
    }
    let result: ManagedMcpToolResult;
    try {
      result = await tool.execute(args, {
        conversationPrivacy: "private",
        ...(options?.toolCallId
          ? { toolCallId: options.toolCallId }
          : undefined),
      });
    } catch (error) {
      if (error instanceof McpToolError) {
        return { status: "error", message: error.message };
      }
      throw error;
    }
    if (result.authorizationPending) {
      return { status: "authorization_pending" };
    }
    return {
      status: "success",
      content: result.providerContent ?? result.content,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : undefined),
    };
  }

  private toToolDescriptor(tool: ManagedMcpTool): ManagedMcpToolDescriptor {
    return {
      name: tool.name,
      rawName: tool.rawName,
      ...(tool.title ? { title: tool.title } : undefined),
      description: tool.description,
      parameters: tool.parameters,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : undefined),
      ...(tool.annotations ? { annotations: tool.annotations } : undefined),
      provider: tool.provider,
      ...(tool.skipReview ? { skipReview: true } : undefined),
    };
  }
}

function toOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function serializeMcpPayload(
  payload: unknown,
  privacy: ThreadPrivacy,
  options: { privateMetadata?: boolean } = {},
): string | undefined {
  if (privacy !== "private") {
    return serializeGenAiAttribute(payload);
  }
  return options.privateMetadata
    ? serializeGenAiAttribute(toGenAiPayloadMetadata(payload))
    : undefined;
}
