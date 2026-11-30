// The tools of each step of a core Turn: the current time, `loadSkill`, the
// web tools, and the file and shell tools of the Conversation's sandbox. The
// sandbox is main's, so it has main's network policy, credential egress and
// skill copies. The Turn's requester gives the credentials, and the sandbox
// starts only on the first call that needs it. Main's Guardian reviews each
// call that needs review.
import type { JsonValue } from "@earendil-works/pi-ai";
import * as z from "zod";
import { credentialAuditSource } from "@/chat/credentials/audit";
import { createAgentSandbox } from "@/chat/agent/sandbox";
import { recordLoadedSkill } from "@/chat/agent/skills";
import { DEFAULT_BASH_COMMAND_TIMEOUT_MS } from "@/chat/sandbox/tool-executors";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
  persistThreadRuntimeState,
} from "@/chat/runtime/thread-state";
import { buildSandboxInput } from "@/chat/tool-support/build-sandbox-input";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import { createBashTool } from "@/chat/tools/sandbox/bash";
import { createEditFileTool } from "@/chat/tools/sandbox/edit-file";
import { createReadFileTool } from "@/chat/tools/sandbox/read-file";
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
import type { TurnLimits } from "./limits";
import { findTurnRequester } from "./requester";
import { findTurnSkills } from "./skills";
import { turnToolHooks } from "./tool-hooks";
import { createTurnToolReview } from "./tool-review";
import type { TurnContextDeps } from "./turn-context";

// The history stores a tool's details as JSON text, which drops undefined
// fields. Main's tools leave optional fields undefined, so the details take
// that same form here.
function storedDetails(details: unknown): JsonValue | undefined {
  return details === undefined
    ? undefined
    : z.json().parse(JSON.parse(JSON.stringify(details)));
}
// Each sandbox tool's own schema parsed the input, so it is an object.
const sandboxInputSchema = z.record(z.string(), z.unknown());

type RunTool = (
  input: unknown,
  context: ToolExecutionContext,
) => Promise<unknown>;

// Adapts one of main's tool definitions to a core tool. A call that may have
// run already runs again only when main marks the tool idempotent.
function coreTool(
  name: string,
  tool: AnyToolDefinition,
  run: RunTool,
): ToolDefinition {
  return {
    name,
    description: tool.description,
    parameters: tool.inputSchema,
    replay: tool.annotations?.idempotentHint ? "safe" : "never",
    async execute(args, context) {
      const input = tool.prepareArguments ? tool.prepareArguments(args) : args;
      const result = normalizeToolResult(await run(input, context), {
        requireStructuredResult: Boolean(tool.outputSchema),
        toolName: name,
      });
      return {
        content: result.content,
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
  const built = buildSandboxInput(name, sandboxInputSchema.parse(input));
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
    getPersistedThreadState(turn.conversationId).then(getPersistedSandboxState),
    findTurnRequester(deps, turn).then(async (requester) => {
      const [review, skills] = await Promise.all([
        createTurnToolReview(deps, turn, requester),
        findTurnSkills(turn, requester),
      ]);
      return { requester, review, skills };
    }),
  ]);
  const sandbox = createAgentSandbox({
    sandboxRef,
    // A sandbox that must be made again keeps its Workspace, as main's does.
    workspace: sandboxRef?.workspaceId
      ? await getWorkspace(deps.executor.db(), sandboxRef.workspaceId)
      : undefined,
    skills: skills.available,
    traceContext: { conversationId: turn.conversationId },
    conversationId: turn.conversationId,
    credentialEgress: requester.credentialContext,
    credentialAuditSource: credentialAuditSource(requester.requester.source),
    prepareSandbox: () => {},
    onSandboxRefChanged: () => {},
    persistSandboxRef: (sandboxRef) =>
      persistThreadRuntimeState(turn.conversationId, { sandboxRef }),
  });
  const hostTools = {
    systemTime: createSystemTimeTool(),
    // Main reads the loaded skill's metadata, which has its invocation
    // policy, not the tool's result.
    loadSkill: createLoadSkillTool(skills.loadable, {
      onSkillLoaded: (loaded) =>
        recordLoadedSkill(
          turn.conversationId,
          skills.available.find(({ name }) => name === loaded.name) ?? loaded,
        ),
    }),
    webSearch: createWebSearchTool(deps.app.config.bot.webSearchModelId, {
      conversationId: turn.conversationId,
      turnId: turn.turnId,
    }),
    // Core Turns have no tool that sends files yet, and the result says so.
    webFetch: createWebFetchTool(
      { writeGeneratedFiles: (files) => sandbox.writeGeneratedFiles(files) },
      { canSendFilesToActiveConversation: false },
    ),
  };
  const sandboxTools = Object.entries(SANDBOX_TOOLS).map(
    ([name, create]) => [name, create()] as const,
  );
  return {
    definitions: [
      ...Object.entries(hostTools).map(([name, tool]) =>
        coreTool(name, tool, (input, { callId, signal }) =>
          Promise.resolve(tool.execute!(input, { signal, toolCallId: callId })),
        ),
      ),
      ...sandboxTools.map(([name, tool]) =>
        withAuthGate(
          deps,
          turn,
          requester,
          coreTool(name, tool, (input, context) =>
            sandbox.tools.execute({
              toolName: name,
              input: sandboxInput(name, input, context),
              signal: context.signal,
            }),
          ),
        ),
      ),
    ],
    hooks: turnToolHooks({
      ctx: deps,
      limits,
      turnId: turn.turnId,
      review,
      tools: new Map<string, AnyToolDefinition>([
        ...Object.entries(hostTools),
        ...sandboxTools,
      ]),
      workspace: sandbox.workspace,
    }),
    close: () => sandbox.close(),
  };
}
