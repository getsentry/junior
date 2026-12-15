// The tools of each step of a core Turn: main's tools from main's registry,
// and the catalog tools (`searchTools`, `executeTool`). The Turn's requester
// gives the credentials. The sandbox starts on the first call that needs it
// and stays open for the Turn's later steps in the wake. Plugin hooks run
// around each call, and Guardian reviews it.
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

// The history stores a tool's details as JSON text, which drops undefined
// fields. Main's tools leave optional fields undefined, so the details take
// that same form here.
function storedDetails(details: unknown): JsonValue | undefined {
  return details === undefined
    ? undefined
    : z.json().parse(JSON.parse(JSON.stringify(details)));
}
// Each tool's own schema parsed the input, so it is an object.
const toolInputSchema = z.record(z.string(), z.unknown());

type RunTool = (
  input: unknown,
  context: ToolExecutionContext,
) => Promise<unknown>;

type PreparedStepCall = PreparedCall & { before: ToolHookResult };

// The call that each tool call of one step runs: its `executeTool` target,
// or itself. As on main, a disabled tool fails before the plugin hooks, and
// `beforeToolExecute` runs before review, so Guardian decides the input that
// runs. The call then runs with that input and the hooks' env.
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
              // The step ran the tool's `prepareArguments` already.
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
    /** The run of a call that returned, for a script that made the call. */
    takeRun(callId: string): StepToolRun | undefined {
      const run = runs.get(callId);
      runs.delete(callId);
      return run;
    },
  };
}

type StepPluginHooks = ReturnType<typeof stepPluginHooks>;

// Adapts one of main's tool definitions to a core tool. Plugin hooks may
// add notes to its result. A call that may have run already runs again only
// when main marks the tool idempotent. Main's sequential tools stay so.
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
    // As main, a disabled tool's call fails before its arguments are
    // checked. Otherwise main's own parse gives an invalid call main's
    // wording.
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

/**
 * The timeout of a bash call: the one it asks for, or the sandbox default,
 * cut to the time left before the step's deadline. Without the cut, a command
 * that the step gave a timeout result would keep running in the sandbox.
 */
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

// Builds the sandbox input of one call, with a bash timeout that ends by the
// step's deadline.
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

// Main's sandbox tools, which run in the Turn's sandbox.
const SANDBOX_TOOL_NAMES = new Set([
  "bash",
  "readFile",
  "writeFile",
  "editFile",
]);

/** Builds the step tools of core Turns that stop at `limits`. */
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

/**
 * Builds the tools of one step of a core Turn. The sandbox reference is kept
 * where main keeps it, so a later wake, and main's engine, reopen the same
 * sandbox.
 */
async function turnTools(
  deps: TurnToolDeps,
  turn: ClaimedTurn,
  inputs: TurnInputRecord[],
  wake: ToolsWake,
  limits: TurnLimits,
  client: ModelClient,
  sandboxes: WakeSandboxes,
  afterScriptCall: ScriptCallObserver = async () => {},
): Promise<StepTools> {
  const [toolState, facts, { requester, review, skills, place }] =
    await Promise.all([
      loadTurnToolState(deps.app, turn.turnId),
      loadTurnStepFacts(deps, turn.turnId),
      findTurnRequester(deps, turn).then(async (requester) => {
        const [review, skills, place] = await Promise.all([
          // Read at review time, after `sandbox` below exists.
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
    toolRun: {
      conversationId: turn.conversationId,
      models: deps.app.config.bot,
      turnId: turn.turnId,
      // Read at call time, after `sandbox` below exists.
      sandbox: () => ({
        workspace: sandbox.workspace,
        workspaceId: () => sandbox.sandboxRef()?.workspaceId,
      }),
    },
  });
  const credentialSource = credentialAuditSource(requester.requester.source);
  // A step whose requester has other credentials gets a new sandbox.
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
        // As main (`chat/agent/index.ts:710`), only a Turn's start replaces
        // an old session: a later step can depend on unpushed work in it.
        rotateOldSession: turn.stepSeq === 0 && !turn.resumed,
        // A sandbox that must be made again keeps its Workspace, as main's
        // does.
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
          // As main, a resumed Sandbox's Previews open for the person whose
          // Turn resumed it (`chat/agent/tools.ts:183-191`).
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
  // As main's `activeModelId`, the Turn's model, or the refusal fallback
  // that answers after a refusal. A step runs the tool calls of the reply
  // before it, so the facts that earlier steps stored have its model.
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
  const activeMcpCatalogs = await withSpan(
    "mcp.restore",
    "mcp.restore",
    {},
    () => mcp.restore(),
  ).catch(async (error: unknown) => {
    await mcp.close();
    throw error;
  });
  const writeGeneratedFiles = (files: FileUpload[]) =>
    sandbox.writeGeneratedFiles(files);
  const tools = createTools(
    skills.loadable,
    {
      // Main reads the loaded skill's metadata, which has its invocation
      // policy, not the tool's result.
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
  const plan = planStepTools(deps.app, turn, tools, {
    activeMcpCatalogs,
    repliesOnWeb: Boolean(toolContext.forkPromptLocation),
    sandbox,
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
  // Artifact tools are core tools, not a registration, and no plugin hook
  // runs at a step's end with its sandbox, so draft builds start here.
  const thenBuildDrafts = async <T>(name: string, run: Promise<T>) => {
    try {
      return await run;
    } finally {
      draftBuilds?.afterToolCall(name);
    }
  };
  const gate = createAuthGate(deps, turn, requester);
  // Each tool that a step can run, directly or as an `executeTool` target.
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
  // As on main, `codemode` comes last, and a script cannot call the model's
  // other tools that are not script tools.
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
  // The Turn's tool calls, for this step attempt: history before the step,
  // plus each charge of its scripts, which the step commits only when it
  // ends. A retried step reads history again.
  let stepToolCalls: Promise<{ count: number }> | undefined;
  // Each call builds its own tool, with the call's deadline. The listed one
  // only describes the tool.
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
    [CODEMODE_TOOL_NAME, listedCodeMode],
  ]);
  // A script call that fails the Turn, such as one whose review is
  // unavailable, ends the step from `afterCall`, as main's fatal tool error
  // aborts its Run. The step makes any other tool's throw a result.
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
    workspace: sandbox.workspace,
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
        // Main's own parse of the envelope, so a bad one fails with main's
        // wording.
        prepareArguments: executeTool.prepareArguments.bind(executeTool),
        // `prepareCall` resolved the target, which runs as it does directly.
        execute: (args, context) =>
          runnable
            .get(pluginHooks.prepared(context.callId).toolName)!
            .execute(args, context),
      },
      {
        ...codeMode,
        // A script call that makes the Turn wait stops the script, and the
        // Turn waits with that call's result, as on main.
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
      },
    ],
    hooks: {
      ...hooks,
      afterCall(input) {
        const failed = failedScripts.get(input.call.id);
        if (failed) throw failed;
        return hooks.afterCall!(input);
      },
    },
    ...(behavior.gated
      ? { onTextStop: answerTextStop(deps, turn.turnId) }
      : undefined),
    onSilentEnd: silentEndContinuation,
    waitBeforeRequest: async (signal) => {
      const wait = await mcpWaitBeforeRequest(deps, turn, mcp);
      if (wait) return wait;
      // Before the prompt, so its AGENTS.md and inputs see the new sandbox.
      await pendingSwitches.beforeRequest(signal);
      return undefined;
    },
    afterReply: async (messages) => {
      // A text reply ends the Turn. Artifact tools are core tools, not a
      // registration, and no plugin hook runs at a Turn's end with its
      // sandbox, so the drafts save here.
      if (messages.at(-1)?.role === "assistant") {
        await saveArtifactDrafts(deps.app, turn.conversationId, sandbox);
      }
      return await agentsInstructionsAfterReply(
        deps.app,
        turn,
        sandbox,
        messages,
      );
    },
    close: async () => {
      forgetStepTools(deps.app, turn);
      // The step's lease ends after close, so no build outlives it.
      await draftBuilds?.settle();
      await mcp.close();
    },
  };
}
