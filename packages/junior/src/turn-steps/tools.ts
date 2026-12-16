import type { JsonValue, ToolCall } from "@earendil-works/pi-ai";
import type { FileUpload } from "chat";
import * as z from "zod";
import { createFileSync } from "@/chat/files/sync";
import { credentialAuditSource } from "@/chat/credentials/audit";
import {
  createAgentSandbox,
  createPluginToolSandbox,
} from "@/chat/agent/sandbox";
import { withSpan } from "@/chat/logging";
import { saveArtifactDrafts } from "@/artifacts/drafts";
import { createArtifactDraftBuilds } from "@/artifacts/draft-builds";
import { instructionActors } from "@/threads/provenance";
import { withToolResultNudges } from "@/chat/plugins/after-tool-hooks";
import {
  createPluginHookRunner,
  toolExecutionInput,
  type PluginHookRunner,
  type ToolHookResult,
} from "@/chat/plugins/hooks/runner";
import { recordLoadedSkill } from "@/chat/agent/skills";
import { DEFAULT_BASH_COMMAND_TIMEOUT_MS } from "@/chat/sandbox/tool-executors";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
  persistThreadRuntimeState,
} from "@/chat/runtime/thread-state";
import { buildSandboxInput } from "@/chat/tool-support/build-sandbox-input";
import { createTools } from "@/chat/tool-support/create-tools";
import { loadTurnToolState } from "@/turn-steps/operation-results";
import {
  EXECUTE_TOOL_NAME,
  prepareCatalogToolCall,
  resolveCatalogToolCall,
} from "@/chat/tool-support/catalog-tool-call";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-support/catalog-search";
import {
  disabledToolMessage,
  type AnyToolDefinition,
} from "@/chat/tool-support/definition";
import { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { createCodeModeTool } from "@/chat/tools/codemode";
import { createExecuteToolTool } from "@/chat/tools/execute-tool";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { getWorkspace } from "@/workspaces/store";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type {
  StepTools,
  ToolDefinition,
  ToolExecutionContext,
} from "@/core/tool";
import { TurnFailedError } from "@/core/turn/failure";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import type { ModelClient } from "@/core/model/client";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import type { ToolsWake } from "@/core/tool";
import { renewPreviewOrigins } from "@/personal-tokens/preview-origins";
import type { TurnToolsBuilder } from "./consumer";
import type { WakeSandboxes } from "./wake-sandboxes";
import type { TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { createAuthGate } from "./auth-gate";
import { throwSandboxAuthRequired, withAuthSignalResult } from "./auth-signal";
import {
  turnToolCallCount,
  withScriptToolCalls,
  type TurnLimits,
} from "./limits";
import { findTurnRequester, inputProvenance } from "./requester";
import {
  ScriptCallWait,
  scriptPipeline,
  type ScriptCallObserver,
  type StepToolRun,
} from "./script-pipeline";
import { findTurnSkills } from "./skills";
import { openTurnMcp } from "./mcp";
import {
  mcpWaitBeforeRequest,
  openMcpSignIn,
  withMcpAuthGate,
} from "./mcp-sign-in";
import {
  buildTurnToolContext,
  readTurnPlace,
  type TurnToolDeps,
} from "./tool-context";
import {
  recordToolStart,
  turnToolHooks,
  type PreparedCall,
} from "./tool-hooks";
import { agentsInstructionsAfterReply } from "./agents-instructions";
import { forgetStepTools, planStepTools } from "./tool-plan";
import { createTurnToolReview } from "./tool-review";
import { answerTextStop } from "./turn-answer";
import { silentEndContinuation } from "./silent-end";
import { stepPendingSwitches } from "./snapshot-ready";

function storedDetails(details: unknown): JsonValue | undefined {
  return details === undefined
    ? undefined
    : z.json().parse(JSON.parse(JSON.stringify(details)));
}
const toolInputSchema = z.record(z.string(), z.unknown());

type RunTool = (
  input: unknown,
  context: ToolExecutionContext,
) => Promise<unknown>;

type PreparedStepCall = PreparedCall & { before: ToolHookResult };

function stepPluginHooks(
  pluginHooks: PluginHookRunner,
  catalogTools: Record<string, AnyToolDefinition>,
) {
  const prepared = new Map<string, PreparedStepCall>();
  const runs = new Map<string, StepToolRun>();
  return {
    async prepareCall(
      call: ToolCall,
      tool: AnyToolDefinition,
    ): Promise<PreparedCall> {
      const target =
        call.name === EXECUTE_TOOL_NAME
          ? prepareCatalogToolCall(
              resolveCatalogToolCall(call.arguments, catalogTools),
            )
          : {
              toolName: call.name,
              definition: tool,
              arguments: toolInputSchema.parse(call.arguments),
            };
      const { toolName, definition } = target;
      if (definition.disabledReason) {
        throw new ToolInputError(
          disabledToolMessage(toolName, definition.disabledReason),
        );
      }
      const before = await pluginHooks.beforeToolExecute({
        name: toolName,
        input: target.arguments,
      });
      const result = { toolName, tool: definition, input: before.input };
      prepared.set(call.id, { ...result, before });
      return result;
    },
    prepared(callId: string): PreparedStepCall {
      const call = prepared.get(callId);
      if (!call) throw new Error(`Tool call ${callId} was not prepared`);
      return call;
    },
    afterToolExecute: pluginHooks.afterToolExecute,
    recordRun(callId: string, run: StepToolRun): void {
      runs.set(callId, run);
    },
    takeRun(callId: string): StepToolRun | undefined {
      const run = runs.get(callId);
      runs.delete(callId);
      return run;
    },
  };
}

type StepPluginHooks = ReturnType<typeof stepPluginHooks>;

function coreTool(
  name: string,
  tool: AnyToolDefinition,
  run: RunTool,
  pluginHooks: StepPluginHooks,
): ToolDefinition {
  return {
    name,
    description: tool.description,
    parameters: tool.inputSchema,
    replay: tool.annotations?.idempotentHint ? "safe" : "never",
    sequential: tool.executionMode === "sequential",
    ...(tool.disabledReason
      ? {
          prepareArguments: () => {
            throw new ToolInputError(
              disabledToolMessage(name, tool.disabledReason!),
            );
          },
        }
      : tool.prepareArguments
        ? { prepareArguments: tool.prepareArguments.bind(tool) }
        : undefined),
    async execute(_args, context) {
      const { before } = pluginHooks.prepared(context.callId);
      const result = normalizeToolResult(
        await run(toolExecutionInput(before), context),
        {
          requireStructuredResult: Boolean(tool.outputSchema),
          toolName: name,
        },
      );
      const nudges = await pluginHooks.afterToolExecute({
        input: before.input,
        name,
        signal: context.signal,
      });
      const returned = {
        content: withToolResultNudges(result, nudges).content,
        details: storedDetails(result.details),
      };
      pluginHooks.recordRun(context.callId, { returned, result, nudges });
      return returned;
    },
  };
}

export function bashTimeoutMs(
  requestedMs: number | undefined,
  deadlineAtMs: number,
  nowMs = Date.now(),
): number {
  return Math.max(
    1,
    Math.min(
      requestedMs ?? DEFAULT_BASH_COMMAND_TIMEOUT_MS,
      deadlineAtMs - nowMs,
    ),
  );
}

function sandboxInput(
  name: string,
  input: unknown,
  { deadlineAtMs }: Pick<ToolExecutionContext, "deadlineAtMs">,
): Record<string, unknown> {
  const built = buildSandboxInput(name, toolInputSchema.parse(input));
  if (name !== "bash") {
    return built;
  }
  const requestedMs = built["timeoutMs"];
  return {
    ...built,
    timeoutMs: bashTimeoutMs(
      typeof requestedMs === "number" ? requestedMs : undefined,
      deadlineAtMs,
    ),
  };
}

const SANDBOX_TOOL_NAMES = new Set([
  "bash",
  "readFile",
  "writeFile",
  "editFile",
]);

export function createTurnTools(
  deps: TurnToolDeps,
  limits: TurnLimits,
): TurnToolsBuilder {
  return (turn, inputs, wake, client, sandboxes, afterScriptCall) =>
    withSpan("agent.step.tools", "agent.step.tools", {}, () =>
      turnTools(
        deps,
        turn,
        inputs,
        wake,
        limits,
        client,
        sandboxes,
        afterScriptCall,
      ),
    );
}

async function turnTools(
  deps: TurnToolDeps,
  turn: ClaimedTurn,
  inputs: TurnInputRecord[],
  wake: ToolsWake,
  limits: TurnLimits,
  client: ModelClient,
  sandboxes: WakeSandboxes,
  afterScriptCall: ScriptCallObserver = async () => {},
): Promise<StepTools & { lead?: boolean }> {
  const [toolState, facts, { requester, review, skills, place }] =
    await Promise.all([
      loadTurnToolState(deps.app, turn.turnId),
      loadTurnStepFacts(deps, turn.turnId),
      findTurnRequester(deps, turn).then(async (requester) => {
        const [review, skills, place] = await Promise.all([
          createTurnToolReview(
            deps,
            turn,
            wake,
            requester,
            () => sandbox.sandboxRef()?.workspaceId,
          ),
          findTurnSkills(deps.app, turn, requester),
          readTurnPlace(deps, turn, requester.requester.source),
        ]);
        return { requester, review, skills, place };
      }),
    ]);
  const pluginHookRunner = createPluginHookRunner(deps.app, {
    actor: requester.requester.payload.actor,
    actors: () => instructionActors(requester.inputs.map(inputProvenance)),
    resolveActorIdentity: async () => {
      const identityId = requester.requester.actorIdentityId;
      return identityId
        ? await readIdentityByIdFromSql(
            deps.app,
            deps.executor.db(),
            identityId,
          )
        : undefined;
    },
    toolRun: {
      conversationId: turn.conversationId,
      models: deps.app.config.bot,
      turnId: turn.turnId,
      sandbox: () => ({
        workspace: sandbox.workspace,
        workspaceId: () => sandbox.sandboxRef()?.workspaceId,
      }),
    },
  });
  const credentialSource = credentialAuditSource(requester.requester.source);
  const sandboxKey = JSON.stringify([
    requester.credentialContext,
    credentialSource,
  ]);
  const sandbox = await sandboxes.forTurn(
    turn.turnId,
    sandboxKey,
    pluginHookRunner,
    async (hooks) => {
      const sandboxRef = getPersistedSandboxState(
        await getPersistedThreadState(deps.app, turn.conversationId),
      );
      return createAgentSandbox(deps.app, {
        actorCommandEnv: () => hooks.current.commandEnv(),
        sandboxRef,
        rotateOldSession: turn.stepSeq === 0 && !turn.resumed,
        workspace: sandboxRef?.workspaceId
          ? await getWorkspace(
              deps.app,
              deps.executor.db(),
              sandboxRef.workspaceId,
            )
          : undefined,
        skills: skills.available,
        traceContext: { conversationId: turn.conversationId },
        tracePropagation: deps.sandboxTracePropagation,
        egressSignals: deps.sandboxEgressSignals,
        conversationId: turn.conversationId,
        credentialEgress: requester.credentialContext,
        credentialAuditSource: credentialSource,
        locationConfiguration: place.locationConfiguration,
        prepareSandbox: async (workspace) => {
          const identityId = requester.requester.actorIdentityId;
          if (identityId) {
            await renewPreviewOrigins(
              deps.app,
              workspace,
              async () =>
                (
                  await readIdentityByIdFromSql(
                    deps.app,
                    deps.executor.db(),
                    identityId,
                  )
                )?.user,
            );
          }
          await hooks.current.prepareSandbox(workspace);
        },
        prepareWorkspace: (workspace, recipe, signal) =>
          hooks.current.prepareWorkspace(workspace, recipe.repos, signal),
        files: deps.attachmentStorage
          ? createFileSync({
              conversationId: turn.conversationId,
              db: deps.app.sql,
              storage: deps.attachmentStorage,
            })
          : undefined,
        onSandboxRefChanged: () => {},
        persistSandboxRef: (sandboxRef) =>
          persistThreadRuntimeState(deps.app, turn.conversationId, {
            sandboxRef,
          }),
      });
    },
  );
  const modelId =
    facts.filter((fact) => fact.kind === "refusal_fallback").at(-1)?.modelId ??
    deps.app.config.bot.modelId;
  const { context: turnContext, behavior } = await buildTurnToolContext(
    deps,
    turn,
    requester,
    sandbox,
    place,
    () => resolveGatewayModel(modelId).input.includes("image"),
  );
  const { destination } = place;
  const mcp = openTurnMcp(deps, turn, requester, {
    pluginHooks: pluginHookRunner,
    conversationPrivacy: turnContext.conversationPrivacy,
    signIn: await openMcpSignIn(deps, turn, requester, {
      waitsForSignIn: behavior.waitsForSignIn,
      destination,
    }),
  });
  const toolContext = { ...turnContext, mcpToolManager: mcp.manager };
  const activeMcpCatalogs = toolContext.lead
    ? []
    : await withSpan("mcp.restore", "mcp.restore", {}, () =>
        mcp.restore(),
      ).catch(async (error: unknown) => {
        await mcp.close();
        throw error;
      });
  const writeGeneratedFiles = (files: FileUpload[]) =>
    sandbox.writeGeneratedFiles(files);
  const tools = createTools(
    skills.loadable,
    {
      onSkillLoaded: (loaded) =>
        recordLoadedSkill(
          deps.app,
          turn.conversationId,
          skills.available.find(({ name }) => name === loaded.name) ?? loaded,
        ),
      writeGeneratedFiles,
    },
    toolContext,
    {
      automationSkills: skills.available,
      pluginSandbox: createPluginToolSandbox(sandbox, {
        handleAuthSignal: async (details) => throwSandboxAuthRequired(details),
      }),
      toolState,
    },
  );
  const pendingSwitches = stepPendingSwitches(
    deps,
    turn,
    inputs,
    sandbox.switchWorkspace,
  );
  const instructionsSandbox = toolContext.lead ? undefined : sandbox;
  const plan = planStepTools(deps.app, turn, tools, {
    lead: Boolean(toolContext.lead),
    activeMcpCatalogs,
    repliesOnWeb: Boolean(toolContext.forkPromptLocation),
    sandbox: instructionsSandbox,
    switchedEvents: pendingSwitches.facts,
  });
  if (
    plan.directTools[SEARCH_TOOLS_NAME] ||
    plan.directTools[EXECUTE_TOOL_NAME]
  ) {
    throw new Error(
      `${SEARCH_TOOLS_NAME} and ${EXECUTE_TOOL_NAME} are reserved for tool catalog discovery`,
    );
  }
  const pluginHooks = stepPluginHooks(pluginHookRunner, plan.catalogTools);
  const draftBuilds = deps.attachmentStorage
    ? createArtifactDraftBuilds(deps.app, {
        sandbox,
        storage: deps.attachmentStorage,
        threadId: turn.conversationId,
      })
    : undefined;
  const thenBuildDrafts = async <T>(name: string, run: Promise<T>) => {
    try {
      return await run;
    } finally {
      draftBuilds?.afterToolCall(name);
    }
  };
  const gate = createAuthGate(deps, turn, requester);
  const runnable = new Map<string, ToolDefinition>(
    Object.entries(tools).map(([name, tool]) => {
      if (SANDBOX_TOOL_NAMES.has(name)) {
        return [
          name,
          gate(
            coreTool(
              name,
              tool,
              (input, context) =>
                thenBuildDrafts(
                  name,
                  sandbox.tools.execute({
                    toolName: name,
                    input: sandboxInput(name, input, context),
                    signal: context.signal,
                  }),
                ),
              pluginHooks,
            ),
            "sandbox",
          ),
        ];
      }
      return [
        name,
        gate(
          withMcpAuthGate(
            deps,
            turn,
            mcp,
            name,
            withAuthSignalResult(
              coreTool(
                name,
                tool,
                (input, { callId, signal }) =>
                  thenBuildDrafts(
                    name,
                    Promise.resolve(
                      tool.execute!(input, {
                        signal,
                        toolCallId: callId,
                        conversationPrivacy: toolContext.conversationPrivacy,
                      }),
                    ),
                  ),
                pluginHooks,
              ),
            ),
          ),
          "call",
        ),
      ];
    }),
  );
  const searchTools = createSearchToolsTool(deps.app, plan.catalogTools, {
    cost: { conversationId: turn.conversationId, turnId: turn.turnId },
    modelId: deps.app.config.bot.fastModelId,
  });
  const executeTool = createExecuteToolTool();
  const catalogModelTools = new Map<string, AnyToolDefinition>([
    ...Object.entries(plan.directTools),
    [SEARCH_TOOLS_NAME, searchTools],
    [EXECUTE_TOOL_NAME, executeTool],
  ]);
  const codeModeTool = (deadlineAtMs: number, countToolCall: () => number) =>
    createCodeModeTool({
      countToolCall,
      maxToolCallsPerTurn: limits.maxToolCallsPerTurn,
      modelOnlyTools: [
        ...[...catalogModelTools.keys()].filter(
          (name) => !Object.hasOwn(plan.scriptTools, name),
        ),
        CODEMODE_TOOL_NAME,
      ],
      pipeline: scriptPipeline({
        review,
        runnable,
        prepareCall: pluginHooks.prepareCall,
        takeRun: pluginHooks.takeRun,
        deadlineAtMs,
        afterScriptCall,
      }),
      scriptTools: plan.scriptTools,
    });
  let stepToolCalls: Promise<{ count: number }> | undefined;
  const listedCodeMode = codeModeTool(0, () => 0);
  const codeMode = coreTool(
    CODEMODE_TOOL_NAME,
    listedCodeMode,
    async (input, { callId, signal, deadlineAtMs }) => {
      stepToolCalls ??= turnToolCallCount(deps, turn.turnId).then((count) => ({
        count,
      }));
      const toolCalls = await stepToolCalls;
      let charged = 0;
      const tool = codeModeTool(deadlineAtMs, () => {
        charged += 1;
        return ++toolCalls.count;
      });
      try {
        const result = await tool.execute!(input, {
          signal,
          toolCallId: callId,
        });
        return {
          ...result,
          details: withScriptToolCalls(
            storedDetails(result["details"]),
            charged,
          ),
        };
      } catch (error) {
        if (error instanceof ScriptCallWait) {
          throw new ScriptCallWait(error.result, charged);
        }
        throw error;
      }
    },
    pluginHooks,
  );
  const modelTools = new Map<string, AnyToolDefinition>([
    ...catalogModelTools,
    ...(!toolContext.lead
      ? [[CODEMODE_TOOL_NAME, listedCodeMode] as const]
      : []),
  ]);
  const failedScripts = new Map<string, TurnFailedError>();
  const hooks = turnToolHooks({
    ctx: deps,
    limits,
    turnId: turn.turnId,
    gated: behavior.gated,
    review,
    tools: modelTools,
    prepareCall: pluginHooks.prepareCall,
    routes: {
      catalogTools: plan.catalogTools,
      modelToolNames: new Set(modelTools.keys()),
      scriptTools: plan.scriptTools,
    },
    workspace: toolContext.lead ? undefined : sandbox.workspace,
    recordStart: (call) => recordToolStart(deps.app, turn, call),
  });
  return {
    client,
    definitions: [
      ...Object.keys(plan.directTools).map((name) => runnable.get(name)!),
      coreTool(
        SEARCH_TOOLS_NAME,
        searchTools,
        (input, { callId, signal }) =>
          Promise.resolve(
            searchTools.execute!(input, { signal, toolCallId: callId }),
          ),
        pluginHooks,
      ),
      {
        name: EXECUTE_TOOL_NAME,
        description: executeTool.description,
        parameters: executeTool.inputSchema,
        replay: "never",
        prepareArguments: executeTool.prepareArguments.bind(executeTool),
        execute: (args, context) =>
          runnable
            .get(pluginHooks.prepared(context.callId).toolName)!
            .execute(args, context),
      },
      ...(toolContext.lead
        ? []
        : [
            {
              ...codeMode,
              async execute(args, context) {
                try {
                  return await codeMode.execute(args, context);
                } catch (error) {
                  if (error instanceof ScriptCallWait) {
                    return {
                      ...error.result,
                      details: withScriptToolCalls(
                        error.result.details,
                        error.charged,
                      ),
                    };
                  }
                  if (error instanceof TurnFailedError) {
                    failedScripts.set(context.callId, error);
                    return {
                      content: [{ type: "text", text: error.message }],
                      isError: true,
                    };
                  }
                  throw error;
                }
              },
            } satisfies ToolDefinition,
          ]),
    ],
    hooks: {
      ...hooks,
      afterCall(input) {
        const failed = failedScripts.get(input.call.id);
        if (failed) throw failed;
        return hooks.afterCall!(input);
      },
    },
    lead: behavior.promptMode === "lead",
    acceptsEmptyStop: behavior.promptMode === "lead",
    ...(behavior.gated
      ? { onTextStop: answerTextStop(deps, turn.turnId, behavior) }
      : undefined),
    onSilentEnd: silentEndContinuation,
    waitBeforeRequest: async (signal) => {
      if (toolContext.lead) return undefined;
      const wait = await mcpWaitBeforeRequest(deps, turn, mcp);
      if (wait) return wait;
      await pendingSwitches.beforeRequest(signal);
      return undefined;
    },
    afterReply: async (messages) => {
      if (instructionsSandbox && messages.at(-1)?.role === "assistant") {
        await saveArtifactDrafts(deps.app, turn.conversationId, sandbox);
      }
      return await agentsInstructionsAfterReply(
        deps.app,
        turn,
        instructionsSandbox,
        messages,
      );
    },
    close: async () => {
      forgetStepTools(deps.app, turn);
      await draftBuilds?.settle();
      await mcp.close();
    },
  };
}
