import { getAppContext } from "@/app/context";
// The tools of each step of a core Turn: the current time, `loadSkill`, the
// web tools, and main's answer, sandbox, plugin and catalog tools
// (`searchTools`, `executeTool`). The Turn's requester gives the credentials,
// and the sandbox starts on the first call that needs it. Plugin hooks run
// around each call, and Guardian reviews it.
import type { JsonValue, ToolCall } from "@earendil-works/pi-ai";
import * as z from "zod";
import { credentialAuditSource } from "@/chat/credentials/audit";
import {
  createAgentSandbox,
  createPluginToolSandbox,
} from "@/chat/agent/sandbox";
import {
  instructionActors,
  instructionProvenanceFor,
} from "@/chat/conversations/provenance";
import { withToolResultNudges } from "@/chat/plugins/after-tool-hooks";
import {
  createPluginHookRunner,
  toolExecutionInput,
  type PluginHookRunner,
  type ToolHookResult,
} from "@/chat/plugins/hooks/runner";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { recordLoadedSkill } from "@/chat/agent/skills";
import { DEFAULT_BASH_COMMAND_TIMEOUT_MS } from "@/chat/sandbox/tool-executors";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
  persistThreadRuntimeState,
} from "@/chat/runtime/thread-state";
import { buildSandboxInput } from "@/chat/tool-support/build-sandbox-input";
import { createAnswerTools } from "@/chat/tool-support/create-tools";
import {
  EXECUTE_TOOL_NAME,
  prepareCatalogToolCall,
  resolveCatalogToolCall,
} from "@/chat/tool-support/catalog-tool-call";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-support/catalog-search";
import {
  disabledToolMessage,
  isSequentialTool,
  type AnyToolDefinition,
} from "@/chat/tool-support/definition";
import { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { createExecuteToolTool } from "@/chat/tools/execute-tool";
import { createBashTool } from "@/chat/tools/sandbox/bash";
import { createEditFileTool } from "@/chat/tools/sandbox/edit-file";
import { createReadFileTool } from "@/chat/tools/sandbox/read-file";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { createWriteFileTool } from "@/chat/tools/sandbox/write-file";
import { createLoadSkillTool } from "@/chat/tools/skill/load-skill";
import { createSystemTimeTool } from "@/chat/tools/system-time";
import { createWebFetchTool } from "@/chat/tools/web/fetch-tool";
import { createWebSearchTool } from "@/chat/tools/web/search";
import { getWorkspace } from "@/chat/workspaces/store";
import type {
  StepTools,
  ToolDefinition,
  ToolExecutionContext,
} from "@/core/tool";
import type { ClaimedTurn } from "@/core/turn/state";
import { withAuthGate } from "./auth-gate";
import { throwSandboxAuthRequired, withAuthSignalResult } from "./auth-signal";
import type { TurnLimits } from "./limits";
import { findTurnRequester } from "./requester";
import { findTurnSkills } from "./skills";
import { buildTurnToolContext } from "./tool-context";
import { turnToolHooks, type PreparedCall } from "./tool-hooks";
import { forgetStepTools, planStepTools } from "./tool-plan";
import { createTurnToolReview } from "./tool-review";
import { answerTextStop } from "./turn-answer";
import type { TurnContextDeps } from "./turn-context";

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
              arguments: toolInputSchema.parse(
                tool.prepareArguments
                  ? tool.prepareArguments(call.arguments)
                  : call.arguments,
              ),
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
    sequential: isSequentialTool(tool),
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
      return {
        content: withToolResultNudges(result, nudges).content,
        details: storedDetails(result.details),
      };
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

const SANDBOX_TOOLS = {
  bash: createBashTool,
  readFile: createReadFileTool,
  writeFile: createWriteFileTool,
  editFile: createEditFileTool,
};

/** Builds the step tools of core Turns that stop at `limits`. */
export function createTurnTools(
  deps: TurnContextDeps,
  limits: TurnLimits,
): (turn: ClaimedTurn) => Promise<StepTools> {
  return (turn) => turnTools(deps, turn, limits);
}

/**
 * Builds the tools of one step of a core Turn. The sandbox reference is kept
 * where main keeps it, so a later step, and main's engine, reopen the same
 * sandbox.
 */
async function turnTools(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  limits: TurnLimits,
): Promise<StepTools> {
  const [sandboxRef, { requester, review, skills }] = await Promise.all([
    getPersistedThreadState(deps.app, turn.conversationId).then(
      getPersistedSandboxState,
    ),
    findTurnRequester(deps, turn).then(async (requester) => {
      const [review, skills] = await Promise.all([
        // Read at review time, after `sandbox` below exists.
        createTurnToolReview(
          deps,
          turn,
          requester,
          () => sandbox.sandboxRef()?.workspaceId,
        ),
        findTurnSkills(turn, requester),
      ]);
      return { requester, review, skills };
    }),
  ]);
  const pluginHookRunner = createPluginHookRunner(deps.app, {
    actor: requester.requester.payload.actor,
    actors: () =>
      instructionActors(
        requester.inputs.map(({ payload }) =>
          instructionProvenanceFor(payload.actor),
        ),
      ),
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
  const sandbox = createAgentSandbox(deps.app, {
    sandboxRef,
    // A sandbox that must be made again keeps its Workspace, as main's does.
    workspace: sandboxRef?.workspaceId
      ? await getWorkspace(deps.app, deps.executor.db(), sandboxRef.workspaceId)
      : undefined,
    skills: skills.available,
    traceContext: { conversationId: turn.conversationId },
    conversationId: turn.conversationId,
    credentialEgress: requester.credentialContext,
    credentialAuditSource: credentialAuditSource(requester.requester.source),
    prepareSandbox: (workspace) => pluginHookRunner.prepareSandbox(workspace),
    prepareWorkspace: (workspace, recipe, signal) =>
      pluginHookRunner.prepareWorkspace(workspace, recipe.repos, signal),
    onSandboxRefChanged: () => {},
    persistSandboxRef: (sandboxRef) =>
      persistThreadRuntimeState(deps.app, turn.conversationId, { sandboxRef }),
  });
  const { context: toolContext, behavior } = await buildTurnToolContext(
    deps,
    turn,
    requester,
    sandbox,
  );
  const listedTools = toolContext.listedTools ?? toolContext.turnTools;
  const hostTools = {
    systemTime: createSystemTimeTool(),
    // Main reads the loaded skill's metadata, which has its invocation
    // policy, not the tool's result.
    loadSkill: createLoadSkillTool(deps.app, skills.loadable, {
      onSkillLoaded: (loaded) =>
        recordLoadedSkill(
          turn.conversationId,
          skills.available.find(({ name }) => name === loaded.name) ?? loaded,
        ),
    }),
    webSearch: createWebSearchTool(
      getAppContext(),
      deps.app.config.bot.webSearchModelId,
      {
        conversationId: turn.conversationId,
        turnId: turn.turnId,
      },
    ),
    // Core Turns have no tool that sends files yet, and the result says so.
    webFetch: createWebFetchTool(
      { writeGeneratedFiles: (files) => sandbox.writeGeneratedFiles(files) },
      { canSendFilesToActiveConversation: false },
    ),
    ...createAnswerTools(
      {
        app: deps.app,
        platform:
          toolContext.location?.provider === "slack" ? "slack" : "local",
        listedTools,
      },
      toolContext.turnTools,
    ),
  };
  const sandboxTools = Object.fromEntries(
    Object.entries(SANDBOX_TOOLS).map(([name, create]) => [name, create()]),
  );
  // As on main, a Turn with an `only` list gets no plugin tools.
  const pluginTools = listedTools.only
    ? {}
    : getPluginTools(
        toolContext,
        createPluginToolSandbox(sandbox, {
          handleAuthSignal: async (details) =>
            throwSandboxAuthRequired(details),
        }),
      );
  for (const name of Object.keys(pluginTools)) {
    if (name in hostTools || name in SANDBOX_TOOLS) {
      throw new Error(`Plugin tool "${name}" conflicts with a core tool`);
    }
  }
  const plan = planStepTools(deps.app, turn, {
    ...hostTools,
    ...sandboxTools,
    ...pluginTools,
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
  const gated = (tool: ToolDefinition) =>
    withAuthGate(deps, turn, requester, tool);
  // Each tool that a step can run, directly or as an `executeTool` target.
  const runnable = new Map<string, ToolDefinition>([
    ...Object.entries(hostTools).map(
      ([name, tool]) =>
        [
          name,
          coreTool(
            name,
            tool,
            (input, { callId, signal }) =>
              Promise.resolve(
                tool.execute!(input, { signal, toolCallId: callId }),
              ),
            pluginHooks,
          ),
        ] as const,
    ),
    ...Object.entries(sandboxTools).map(
      ([name, tool]) =>
        [
          name,
          gated(
            coreTool(
              name,
              tool,
              (input, context) =>
                sandbox.tools.execute({
                  toolName: name,
                  input: sandboxInput(name, input, context),
                  signal: context.signal,
                }),
              pluginHooks,
            ),
          ),
        ] as const,
    ),
    ...Object.entries(pluginTools).map(
      ([name, tool]) =>
        [
          name,
          gated(
            withAuthSignalResult(
              coreTool(
                name,
                tool,
                (input, { callId, signal }) =>
                  Promise.resolve(
                    tool.execute!(input, {
                      signal,
                      toolCallId: callId,
                      conversationPrivacy: toolContext.conversationPrivacy,
                    }),
                  ),
                pluginHooks,
              ),
            ),
          ),
        ] as const,
    ),
  ]);
  const searchTools = createSearchToolsTool(
    getAppContext(),
    plan.catalogTools,
    {
      cost: { conversationId: turn.conversationId, turnId: turn.turnId },
      modelId: deps.app.config.bot.fastModelId,
    },
  );
  const executeTool = createExecuteToolTool();
  const modelTools = new Map<string, AnyToolDefinition>([
    ...Object.entries(plan.directTools),
    [SEARCH_TOOLS_NAME, searchTools],
    [EXECUTE_TOOL_NAME, executeTool],
  ]);
  return {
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
        sequential: isSequentialTool(executeTool),
        // `prepareCall` resolved the target, which runs as it does directly.
        execute: (args, context) =>
          runnable
            .get(pluginHooks.prepared(context.callId).toolName)!
            .execute(args, context),
      },
    ],
    hooks: turnToolHooks({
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
    }),
    ...(behavior.gated
      ? { onTextStop: answerTextStop(deps, turn.turnId) }
      : undefined),
    close: () => {
      forgetStepTools(deps.app, turn);
      sandbox.close();
    },
  };
}
