import type { AppContext } from "@/app/context-types";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  toGenAiPayloadMetadata,
  toGenAiPayloadTraceAttributes,
  type ThreadPrivacy,
} from "@/chat/thread-privacy";
import { serializeGenAiAttribute } from "@/chat/logging";
import {
  logWarn,
  withSpan,
  type LogContext,
  type SetSpanAttributes,
} from "@/chat/logging";
import { shouldEmitDevAgentTrace } from "@/chat/runtime/dev-agent-trace";
import {
  AuthorizationFlowDisabledError,
  AuthorizationPauseError,
} from "@/chat/services/auth-pause";
import type { PluginAuthOrchestration } from "@/chat/services/plugin-auth-orchestration";
import { buildReportedProgressStatus } from "@/chat/runtime/report-progress";
import type { AssistantStatusSpec } from "@/chat/slack/assistant-thread/status";
import type { SandboxTools } from "@/chat/sandbox/sandbox";
import type { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import {
  disabledToolMessage,
  type AnyToolDefinition,
} from "@/chat/tool-support/definition";
import type { ToolExecutionReport } from "@/chat/tool-support/tool-execution-report";
import { privateTraceResultAttributes } from "@/chat/tool-support/private-trace-result";
import {
  EXECUTE_TOOL_NAME,
  prepareCatalogToolCall,
  resolveCatalogToolCall,
} from "@/chat/tool-support/catalog-tool-call";
import { buildSandboxInput } from "@/chat/tool-support/build-sandbox-input";
import { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import {
  handleToolExecutionError,
  toolErrorSpanAttributes,
} from "@/chat/tool-support/tool-error-handler";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  toolExecutionInput,
  type PluginHookRunner,
} from "@/chat/plugins/hooks/runner";
import {
  withToolResultNudges,
  type ToolResultNudge,
} from "@/chat/plugins/after-tool-hooks";
import { createExecuteToolTool } from "@/chat/tools/execute-tool";
import { planToolExposure } from "@/chat/tool-exposure";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import type { SearchToolsRerank } from "@/chat/tool-support/catalog-search-rerank";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-support/catalog-search";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import {
  reviewToolActions,
  ToolActionRejectedError,
  type ToolAction,
  type ToolActionReview,
  type ToolActionReviewResult,
} from "@/chat/guardian/gate";
import {
  getToolActionRejectionMarker,
  type ToolActionRejectionMarker,
} from "@/chat/guardian/history";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import type { CodeModeToolOptions } from "@/chat/codemode/bridge";
import { createCodeModeTool } from "@/chat/tools/codemode";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";
import {
  capToolResult,
  toolResultModelChars,
} from "@/chat/tool-support/result-cap";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";

const TOOL_ABORT_SETTLE_GRACE_MS = 2_000;

async function untilPreempted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return await work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  const preempted = new Promise<never>((_, reject) => {
    onAbort = () => {
      timer = setTimeout(
        () => reject(signal.reason),
        TOOL_ABORT_SETTLE_GRACE_MS,
      );
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, preempted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    work.catch(() => undefined);
  }
}

type NormalizedToolResult = ReturnType<typeof normalizeToolResult>;

export interface ToolPipelineOptions {
  catalogTools: Record<string, AnyToolDefinition>;
  sandbox: SkillSandbox;
  spanContext: LogContext;
  onStatus?:
    | ((status: AssistantStatusSpec) => void | Promise<void>)
    | undefined;
  sandboxTools?: SandboxTools | undefined;
  pluginAuthOrchestration?: PluginAuthOrchestration | undefined;
  onToolCall?:
    | ((
        toolCallId: string,
        toolName: string,
        params: Record<string, unknown>,
      ) => void | Promise<void>)
    | undefined;
  agentHooks?: PluginHookRunner | undefined;
  conversationPrivacy?: ThreadPrivacy | undefined;
  onToolResult?:
    | ((report: ToolExecutionReport) => void | Promise<void>)
    | undefined;
  actionReview?: ToolActionReview | undefined;
  workspace?: Pick<SandboxWorkspace, "writeFiles"> | undefined;
}

export interface ScriptToolCall {
  toolCallId: string;
  toolName: string;
  tool: AnyToolDefinition;
  input: unknown;
  signal: AbortSignal;
  review(action: ToolAction): Promise<ToolActionReviewResult>;
}

export type ScriptToolCallOutcome =
  | { status: "ok"; result: NormalizedToolResult; nudges: ToolResultNudge[] }
  | { status: "preempted" }
  | {
      status: "rejected";
      error: ToolActionRejectedError;
      marker?: ToolActionRejectionMarker | undefined;
    }
  | { status: "error"; error: Error };

type TracedToolCall =
  | { kind: "completed"; result: NormalizedToolResult }
  | { kind: "preempted"; result: NormalizedToolResult & { isError: false } }
  | { kind: "rejected"; error: ToolActionRejectedError };

interface ToolCallTarget {
  toolName: string;
  params: Record<string, unknown>;
}

interface PreparedToolCall {
  action: ToolAction;
  executionInput: Record<string, unknown>;
}

export function createToolPipeline(
  app: Pick<AppContext, "config">,
  options: ToolPipelineOptions,
) {
  const {
    sandbox,
    spanContext,
    onStatus,
    sandboxTools,
    pluginAuthOrchestration,
    onToolCall,
    agentHooks,
    conversationPrivacy,
    onToolResult,
    actionReview,
    workspace,
  } = options;
  const shouldTrace = shouldEmitDevAgentTrace(app);
  const effectiveConversationPrivacy = conversationPrivacy ?? "private";
  const serializeToolPayload = (
    payload: unknown,
    options: { exposePrivate?: boolean; privateMetadata?: boolean } = {},
  ) =>
    effectiveConversationPrivacy === "private" && !options.exposePrivate
      ? options.privateMetadata
        ? serializeGenAiAttribute(toGenAiPayloadMetadata(payload))
        : undefined
      : serializeGenAiAttribute(payload);
  const notifyToolResult = async (report: ToolExecutionReport) => {
    try {
      await onToolResult?.(report);
    } catch (error) {
      logWarn("tool.result.observer.failed", {
        "gen_ai.tool.name": report.toolName,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
  };
  const reportedToolResult = (
    result: unknown,
    isSandbox: boolean,
    normalized: ReturnType<typeof normalizeToolResult>,
  ): unknown => {
    const unwrapped = isSandbox
      ? (result as { result: unknown }).result
      : result;
    if (
      unwrapped &&
      typeof unwrapped === "object" &&
      !Array.isArray(unwrapped) &&
      "content" in unwrapped &&
      !("details" in unwrapped)
    ) {
      return { content: normalized.content };
    }
    return normalized.details;
  };
  const prepareCall = async (args: {
    toolCallId: string;
    params: Record<string, unknown>;
    toolDef: AnyToolDefinition;
    toolName: string;
  }): Promise<PreparedToolCall> => {
    const { toolCallId, params, toolDef, toolName } = args;
    if (typeof toolDef.execute !== "function") {
      throw new Error(`Tool ${toolName} does not define an executor.`);
    }
    if (toolDef.disabledReason) {
      throw new ToolInputError(
        disabledToolMessage(toolName, toolDef.disabledReason),
      );
    }

    const beforeTool = agentHooks
      ? await agentHooks.beforeToolExecute({
          name: toolName,
          input: params,
        })
      : { input: params, env: {} };
    const toolInput = beforeTool.input;
    const executionInput = toolExecutionInput(beforeTool);
    await onToolCall?.(toolCallId, toolName, toolInput);
    return {
      action: { toolCallId, toolName, tool: toolDef, input: toolInput },
      executionInput,
    };
  };
  const executeReviewed = async (args: {
    prepared: PreparedToolCall;
    review: ToolActionReviewResult;
    signal: AbortSignal | undefined;
    setSpanAttributes: SetSpanAttributes;
  }) => {
    const { prepared, review, signal, setSpanAttributes } = args;
    const { executionInput } = prepared;
    const {
      toolCallId,
      toolName,
      tool: toolDef,
      input: toolInput,
    } = prepared.action;
    const guardianAttributes = guardianSpanAttributes(review);
    if (guardianAttributes) {
      setSpanAttributes(guardianAttributes);
    }
    if (!review.allowed) {
      throw review.error;
    }
    const sandboxInput = buildSandboxInput(toolName, executionInput);
    const isSandbox = Boolean(sandboxTools?.supports(toolName));
    const result = await untilPreempted(
      isSandbox
        ? sandboxTools!.execute({
            toolName,
            input: sandboxInput,
            ...(signal ? { signal } : undefined),
          })
        : Promise.resolve(
            toolDef.execute!(executionInput, {
              experimental_context: sandbox,
              ...(signal ? { signal } : undefined),
              conversationPrivacy: effectiveConversationPrivacy,
              toolCallId,
            }),
          ),
      signal,
    );

    const toolResult = normalizeToolResult(result, {
      requireStructuredResult: Boolean(toolDef.outputSchema),
      toolName,
    });
    if (isSandbox && pluginAuthOrchestration) {
      await pluginAuthOrchestration.maybeHandleAuthSignal(toolResult.details);
    }
    const nudges = agentHooks
      ? await agentHooks.afterToolExecute({
          input: toolInput,
          name: toolName,
          ...(signal ? { signal } : undefined),
        })
      : [];
    const resultAttributeValue = reportedToolResult(
      result,
      isSandbox,
      toolResult,
    );
    let projectedPrivateResult: unknown;
    let hasProjectedPrivateResult = false;
    if (
      effectiveConversationPrivacy === "private" &&
      toolDef.privateTraceResult
    ) {
      try {
        projectedPrivateResult =
          toolDef.privateTraceResult(resultAttributeValue);
        hasProjectedPrivateResult = projectedPrivateResult !== undefined;
      } catch (error) {
        logWarn("tool.private.trace_projection.failed", {
          "error.type": error instanceof Error ? error.name : typeof error,
          "gen_ai.tool.name": toolName,
        });
      }
    }
    const toolResultAttribute =
      effectiveConversationPrivacy === "private" &&
      toolDef.privateTraceResult &&
      !hasProjectedPrivateResult
        ? undefined
        : serializeToolPayload(
            hasProjectedPrivateResult
              ? projectedPrivateResult
              : resultAttributeValue,
            {
              exposePrivate: hasProjectedPrivateResult,
              privateMetadata: true,
            },
          );
    if (toolResultAttribute) {
      setSpanAttributes({
        "gen_ai.tool.call.result": toolResultAttribute,
        ...(hasProjectedPrivateResult
          ? privateTraceResultAttributes()
          : undefined),
        ...toGenAiPayloadTraceAttributes(
          "gen_ai.tool.call.result",
          resultAttributeValue,
        ),
      });
    }
    await notifyToolResult({
      ok: true,
      params: toolInput,
      result: resultAttributeValue,
      toolCallId,
      toolName,
    });
    return { result: toolResult, nudges };
  };
  const executeDefinition = async (args: {
    toolCallId: string;
    params: Record<string, unknown>;
    signal: AbortSignal | undefined;
    setSpanAttributes: SetSpanAttributes;
    toolDef: AnyToolDefinition;
    toolName: string;
  }) => {
    const prepared = await prepareCall(args);
    const reviews = await reviewToolActions(
      [prepared.action],
      actionReview,
      args.signal,
    );
    const { result, nudges } = await executeReviewed({
      prepared,
      review: reviews.get(args.toolCallId)!,
      signal: args.signal,
      setSpanAttributes: args.setSpanAttributes,
    });
    const capped = await capToolResult(result, {
      toolCallId: args.toolCallId,
      workspace,
    });
    const modelResult = withToolResultNudges(capped, nudges);
    args.setSpanAttributes({
      "app.tool_call.result.model_chars": toolResultModelChars(
        modelResult.content,
      ),
    });
    return modelResult;
  };
  const reportStatus = async (
    executionToolName: string,
    params: Record<string, unknown>,
  ) => {
    const status =
      executionToolName === "reportProgress"
        ? buildReportedProgressStatus(params)
        : undefined;
    if (status) {
      await onStatus?.(status);
    }
  };
  const traceCall = async (
    call: {
      attributes?: Record<string, unknown>;
      description: string;
      params: unknown;
      signal: AbortSignal | undefined;
      toolCallId: string;
      toolName: string;
    },
    body: (
      setSpanAttributes: SetSpanAttributes,
      target: ToolCallTarget,
    ) => Promise<NormalizedToolResult>,
  ): Promise<TracedToolCall> => {
    const { params, signal, toolCallId, toolName } = call;
    const toolArgumentsAttribute = serializeToolPayload(params, {
      privateMetadata: true,
    });
    const toolArgumentsMetadata = toGenAiPayloadTraceAttributes(
      "gen_ai.tool.call.arguments",
      params,
    );
    return await withSpan(
      `execute_tool ${toolName}`,
      "gen_ai.execute_tool",
      spanContext,
      async (setSpanAttributes): Promise<TracedToolCall> => {
        const target: ToolCallTarget = {
          toolName,
          params: params as Record<string, unknown>,
        };

        try {
          return {
            kind: "completed",
            result: await body(setSpanAttributes, target),
          };
        } catch (error) {
          if (
            signal?.aborted &&
            !(
              error instanceof AuthorizationPauseError ||
              error instanceof AuthorizationFlowDisabledError ||
              error instanceof ToolActionRejectedError
            )
          ) {
            const preempted = makeStructuredToolOutput({
              aborted: true as const,
              target: target.toolName,
            });
            await notifyToolResult({
              ok: true,
              params: target.params,
              result: preempted.details,
              toolCallId,
              toolName: target.toolName,
            });
            return {
              kind: "preempted",
              result: { ...preempted, isError: false },
            };
          }
          await notifyToolResult({
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            params: target.params,
            toolCallId,
            toolName: target.toolName,
          });
          if (
            error instanceof AuthorizationPauseError ||
            error instanceof AuthorizationFlowDisabledError
          ) {
            setSpanAttributes(toolErrorSpanAttributes(error));
            throw error;
          }
          if (error instanceof ToolActionRejectedError) {
            return { kind: "rejected", error };
          }
          handleToolExecutionError(
            error,
            target.toolName,
            toolCallId,
            shouldTrace,
            effectiveConversationPrivacy,
            setSpanAttributes,
          );
        }
      },
      {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": toolName,
        "gen_ai.tool.description": call.description,
        "gen_ai.tool.type": "function",
        ...toolArgumentsMetadata,
        "gen_ai.tool.call.id": toolCallId,
        ...(toolArgumentsAttribute
          ? { "gen_ai.tool.call.arguments": toolArgumentsAttribute }
          : undefined),
        ...call.attributes,
      },
    );
  };

  return {
    async callFromModel(call: {
      params: unknown;
      signal: AbortSignal | undefined;
      toolCallId: string;
      toolDef: AnyToolDefinition;
      toolName: string;
    }) {
      const { signal, toolCallId, toolDef, toolName } = call;
      const traced = await traceCall(
        {
          description: toolDef.description,
          params: call.params,
          signal,
          toolCallId,
          toolName,
        },
        async (setSpanAttributes, target) => {
          const parsed = target.params;
          if (toolName === EXECUTE_TOOL_NAME) {
            const resolvedCatalogCall = resolveCatalogToolCall(
              parsed,
              options.catalogTools,
            );
            target.toolName = resolvedCatalogCall.toolName;
            target.params = resolvedCatalogCall.arguments;
            setSpanAttributes({
              "gen_ai.tool.dispatcher.name": EXECUTE_TOOL_NAME,
              "gen_ai.tool.description":
                resolvedCatalogCall.definition.description,
              "gen_ai.tool.name": resolvedCatalogCall.toolName,
            });
            const catalogCall = prepareCatalogToolCall(resolvedCatalogCall);
            target.params = catalogCall.arguments;
            await reportStatus(target.toolName, target.params);
            return await executeDefinition({
              toolCallId,
              params: catalogCall.arguments,
              signal,
              setSpanAttributes,
              toolDef: catalogCall.definition,
              toolName: catalogCall.toolName,
            });
          }

          await reportStatus(target.toolName, target.params);
          return await executeDefinition({
            toolCallId,
            params: parsed,
            signal,
            setSpanAttributes,
            toolDef,
            toolName,
          });
        },
      );
      if (traced.kind === "rejected") {
        throw traced.error;
      }
      return traced.result;
    },

    async reviewScriptCalls(
      actions: readonly ToolAction[],
      signal: AbortSignal | undefined,
    ) {
      return await reviewToolActions(actions, actionReview, signal);
    },

    async callFromScript(call: ScriptToolCall): Promise<ScriptToolCallOutcome> {
      const { signal, tool, toolCallId, toolName } = call;
      let nudges: ToolResultNudge[] = [];
      let traced: TracedToolCall;
      try {
        traced = await traceCall(
          {
            attributes: { "gen_ai.tool.dispatcher.name": CODEMODE_TOOL_NAME },
            description: tool.description,
            params: call.input,
            signal,
            toolCallId,
            toolName,
          },
          async (setSpanAttributes) => {
            const input = call.input ?? {};
            if (typeof input !== "object" || Array.isArray(input)) {
              throw new ToolInputError(
                `${CODEMODE_TOOL_NAME} arguments for ${toolName} must be an object.`,
              );
            }
            const { arguments: params } = prepareCatalogToolCall(
              {
                arguments: input as Record<string, unknown>,
                definition: tool,
                toolName,
              },
              CODEMODE_TOOL_NAME,
            );
            await reportStatus(toolName, params);
            const prepared = await prepareCall({
              toolCallId,
              params,
              toolDef: tool,
              toolName,
            });
            const reviewed = await executeReviewed({
              prepared,
              review: await call.review(prepared.action),
              signal,
              setSpanAttributes,
            });
            nudges = reviewed.nudges;
            return reviewed.result;
          },
        );
      } catch (error) {
        if (
          error instanceof AuthorizationPauseError ||
          error instanceof AuthorizationFlowDisabledError
        ) {
          throw error;
        }
        return {
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
      if (traced.kind === "completed") {
        return { status: "ok", result: traced.result, nudges };
      }
      if (traced.kind === "preempted") {
        return { status: "preempted" };
      }
      const projected = actionReview?.projectToolResult(toolCallId, {
        details: {},
        isError: true,
      });
      return {
        status: "rejected",
        error: traced.error,
        marker: getToolActionRejectionMarker(projected),
      };
    },
  };
}

export type ToolPipeline = ReturnType<typeof createToolPipeline>;

export interface PiAgentToolsOptions {
  spanContext: LogContext;
  searchToolsRerank: SearchToolsRerank;
  onStatus?:
    | ((status: AssistantStatusSpec) => void | Promise<void>)
    | undefined;
  sandboxTools?: SandboxTools;
  pluginAuthOrchestration?: PluginAuthOrchestration;
  onToolCall?: (
    toolCallId: string,
    toolName: string,
    params: Record<string, unknown>,
  ) => void | Promise<void>;
  agentHooks?: PluginHookRunner;
  conversationPrivacy?: ThreadPrivacy | undefined;
  onToolResult?:
    | ((report: ToolExecutionReport) => void | Promise<void>)
    | undefined;
  actionReview?: ToolActionReview;
  codeMode?: Pick<
    CodeModeToolOptions,
    "countToolCall" | "maxToolCallsPerTurn"
  > & {
    workspace?: Pick<SandboxWorkspace, "writeFiles">;
  };
}

export function createPiAgentTools(
  app: Pick<AppContext, "config" | "stores">,
  tools: Record<string, AnyToolDefinition>,
  sandbox: SkillSandbox,
  {
    spanContext,
    searchToolsRerank,
    onStatus,
    sandboxTools,
    pluginAuthOrchestration,
    onToolCall,
    agentHooks,
    conversationPrivacy,
    onToolResult,
    actionReview,
    codeMode,
  }: PiAgentToolsOptions,
): AgentTool[] {
  const plannedTools = planToolExposure(tools);
  const visibleTools: Record<string, AnyToolDefinition> = {
    ...plannedTools.directTools,
  };
  if (visibleTools[SEARCH_TOOLS_NAME] || visibleTools[EXECUTE_TOOL_NAME]) {
    throw new Error(
      `${SEARCH_TOOLS_NAME} and ${EXECUTE_TOOL_NAME} are reserved for tool catalog discovery`,
    );
  }
  if (visibleTools[CODEMODE_TOOL_NAME]) {
    throw new Error(`${CODEMODE_TOOL_NAME} is reserved for Code Mode`);
  }
  visibleTools[SEARCH_TOOLS_NAME] = createSearchToolsTool(
    app,
    plannedTools.catalogTools,
    searchToolsRerank,
  );
  visibleTools[EXECUTE_TOOL_NAME] = createExecuteToolTool();
  const pipeline = createToolPipeline(app, {
    catalogTools: plannedTools.catalogTools,
    sandbox,
    spanContext,
    onStatus,
    sandboxTools,
    pluginAuthOrchestration,
    onToolCall,
    agentHooks,
    conversationPrivacy,
    onToolResult,
    actionReview,
    workspace: codeMode?.workspace,
  });
  if (codeMode) {
    const modelOnlyTools = [
      ...Object.keys(visibleTools).filter(
        (name) => !Object.hasOwn(plannedTools.scriptTools, name),
      ),
      CODEMODE_TOOL_NAME,
    ];
    visibleTools[CODEMODE_TOOL_NAME] = createCodeModeTool({
      countToolCall: codeMode.countToolCall,
      maxToolCallsPerTurn: codeMode.maxToolCallsPerTurn,
      modelOnlyTools,
      pipeline,
      scriptTools: plannedTools.scriptTools,
    });
  }
  return Object.entries(visibleTools).map(([toolName, toolDef]) => ({
    name: toolName,
    label: toolName,
    description: toolDef.description,
    parameters: toolDef.inputSchema as AgentTool["parameters"],
    prepareArguments: toolDef.disabledReason
      ? () => {
          throw new ToolInputError(
            disabledToolMessage(toolName, toolDef.disabledReason!),
          );
        }
      : toolDef.prepareArguments,
    executionMode: toolDef.executionMode,
    execute: async (
      toolCallId: unknown,
      params: unknown,
      signal?: AbortSignal,
    ) => {
      if (typeof toolCallId !== "string" || toolCallId.length === 0) {
        throw new Error("Pi tool execution requires a non-empty tool call id.");
      }
      return await pipeline.callFromModel({
        params,
        signal,
        toolCallId,
        toolDef,
        toolName,
      });
    },
  }));
}
