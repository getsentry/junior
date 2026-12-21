import type { AppContext } from "@/app/context-types";
import type { OwnedObjectAnnotation } from "@sentry/junior-plugin-api";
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
import type {
  PluginMcpConfig,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import type { PluginDefinition } from "@/chat/plugins/types";
import { unlistedGuardianTools } from "@/chat/plugins/guardian-tools";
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
  McpServiceAccountToolError,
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
  return `mcp__${provider}__${toolName}`;
}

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

type McpToolMarks = Pick<PluginMcpListedTool, "name" | "annotations">;

function trustedReadOnly(
  mcp: PluginMcpConfig | undefined,
  tool: McpToolMarks,
): boolean {
  return (
    mcp?.trustReadOnlyHints === true &&
    tool.annotations?.readOnlyHint === true &&
    tool.annotations.destructiveHint !== true
  );
}

export function mcpToolSkipsReview(
  mcp: PluginMcpConfig | undefined,
  tool: McpToolMarks,
): boolean {
  return (
    mcp?.guardian?.skipReview?.includes(tool.name) === true ||
    trustedReadOnly(mcp, tool)
  );
}

function serviceAccountAllowsTool(
  plugin: PluginDefinition,
  tool: PluginMcpListedTool,
): boolean {
  return (
    serviceAccountAllows(plugin.manifest, { tool: tool.name }) ||
    trustedReadOnly(plugin.manifest.mcp, tool)
  );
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
  readOnly: boolean;
  structuredContent?: unknown;
  toolName: string;
}

export interface McpAuthorizationContext {
  intent?: string;
  toolName?: string;
}

export interface McpToolManagerOptions {
  registrations?: readonly PluginRegistration[];
  authProviderFactory?: (
    plugin: PluginDefinition,
  ) =>
    | OAuthClientProvider
    | undefined
    | Promise<OAuthClientProvider | undefined>;
  serviceAccountProviderFactory?: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  auditAttributes?: Record<string, string>;
  fetch?: typeof fetch;
  onAuthorizationRequired?: (
    provider: string,
    error: McpAuthorizationRequiredError,
    context?: McpAuthorizationContext,
  ) => Promise<boolean | void> | boolean | void;
  beforeToolCall?: (input: {
    arguments: Record<string, unknown>;
    provider: string;
    toolName: string;
  }) => Promise<Record<string, unknown>>;
  onToolSuccess?: (
    input: McpToolSuccessHookInput,
  ) => Promise<OwnedObjectAnnotation[] | void> | OwnedObjectAnnotation[] | void;
}

export interface ManagedMcpToolResult {
  cards?: OwnedObjectAnnotation[];
  authorizationPending?: boolean;
  content: Array<TextContent | ImageContent>;
  providerContent?: Array<TextContent | ImageContent>;
  structuredContent?: unknown;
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
  skipReview?: true;
}

export interface ManagedMcpTool extends ManagedMcpToolDescriptor {
  execute: (
    args: Record<string, unknown>,
    options?: {
      authorizationIntent?: string;
      threadPrivacy?: ThreadPrivacy;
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
  private readonly actorClientsByProvider = new Map<string, PluginMcpClient>();
  private readonly serviceAccountProviders = new Set<string>();
  private readonly clientPromisesByProvider = new Map<
    string,
    Promise<PluginMcpClient>
  >();
  private readonly toolsByProvider = new Map<string, ManagedMcpTool[]>();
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

  isAuthorizationPending(provider: string): boolean {
    return this.authorizationPendingProviders.has(provider);
  }

  async activateProvider(
    provider: string,
    authorizationContext?: McpAuthorizationContext,
    { signIn = true }: { signIn?: boolean } = {},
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
          signIn,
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

  private filterServiceAccountOnlyTools(
    plugin: PluginDefinition,
    tools: PluginMcpListedTool[],
  ): PluginMcpListedTool[] {
    if (!serviceAccountOnly(plugin.manifest)) {
      return tools;
    }
    return tools.filter((tool) => serviceAccountAllowsTool(plugin, tool));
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
    } else if (serviceAccountOnly(plugin.manifest)) {
      throw new McpServiceAccountRequiredError(
        plugin.manifest.name,
        plugin.manifest.displayName,
      );
    }
    const client = this.newClient(
      plugin,
      serviceAccount ?? (await this.options.authProviderFactory?.(plugin)),
    );
    this.clientsByProvider.set(plugin.manifest.name, client);
    return client;
  }

  private newClient(
    plugin: PluginDefinition,
    authProvider: OAuthClientProvider | undefined,
  ): PluginMcpClient {
    return new PluginMcpClient(this.app, plugin, {
      ...(authProvider ? { authProvider } : undefined),
      ...(this.options.fetch ? { fetch: this.options.fetch } : undefined),
    });
  }

  private async clientForTool(
    plugin: PluginDefinition,
    client: PluginMcpClient,
    tool: PluginMcpListedTool,
  ): Promise<PluginMcpClient> {
    const provider = plugin.manifest.name;
    if (
      !this.serviceAccountProviders.has(provider) ||
      serviceAccountAllowsTool(plugin, tool)
    ) {
      return client;
    }
    const existing = this.actorClientsByProvider.get(provider);
    if (existing) {
      return existing;
    }
    const authProvider = serviceAccountOnly(plugin.manifest)
      ? undefined
      : await this.options.authProviderFactory?.(plugin);
    if (!authProvider) {
      throw new McpServiceAccountToolError(
        plugin.manifest.displayName,
        tool.name,
      );
    }
    const actorClient = this.newClient(plugin, authProvider);
    this.actorClientsByProvider.set(provider, actorClient);
    return actorClient;
  }

  private logToolCallAudit(
    plugin: PluginDefinition,
    tool: PluginMcpListedTool,
    attributes: Record<string, string>,
  ): void {
    const usedServiceAccount =
      this.serviceAccountProviders.has(plugin.manifest.name) &&
      serviceAccountAllowsTool(plugin, tool);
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
      ...(mcpToolSkipsReview(plugin.manifest.mcp, tool)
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
        const threadPrivacy = options?.threadPrivacy ?? "private";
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
        const argumentAttribute = serializeMcpPayload(
          resolvedArgs,
          threadPrivacy,
          { privateMetadata: true },
        );

        return await withSpan(
          `execute_tool ${managedToolName}`,
          "gen_ai.execute_tool",
          {},
          async () => {
            try {
              const callClient = await this.clientForTool(plugin, client, tool);
              const result = await callClient.callTool(
                tool.name,
                resolvedArgs,
                options?.signal,
              );
              if ("isError" in result && result.isError) {
                throw new McpToolResultError(extractMcpErrorMessage(result));
              }
              this.logToolCallAudit(plugin, tool, {
                "gen_ai.tool.name": managedToolName,
                ...(options?.toolCallId
                  ? { "gen_ai.tool.call.id": options.toolCallId }
                  : undefined),
              });

              const resultAttribute = serializeMcpPayload(
                result,
                threadPrivacy,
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
                  true,
                ))
              ) {
                const parkedContent = [
                  { type: "text" as const, text: "Authorization pending." },
                ];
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
                  threadPrivacy,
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
    context: McpAuthorizationContext | undefined,
    signIn: boolean,
  ): Promise<boolean> {
    const plugin = this.pluginsByProvider.get(provider);
    if (plugin && serviceAccountOnly(plugin.manifest)) {
      this.forgetProvider(provider);
      throw new McpServiceAccountRequiredError(
        provider,
        plugin.manifest.displayName,
      );
    }
    if (!signIn) {
      this.forgetProvider(provider);
      return false;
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

  getResolvedActiveTools(
    options: { provider?: string; withWrapped?: boolean } = {},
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
          (tool) => options.withWrapped || !wrappedTools.has(tool.rawName),
        ),
      );
    }

    return resolved;
  }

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
        threadPrivacy: "private",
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
