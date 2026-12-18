import type { Destination } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type {
  CoreMcpTurn,
  McpAuthOrchestrationInput,
} from "@/chat/services/mcp-auth-orchestration";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  signInWaiter,
  signInWaitReason,
  signInAuthorization,
  reusableLink,
  signInWaitResult,
  type SignInDeps,
  type SignInWaiter,
} from "./auth-gate";
import { parseMcpProviderFromToolName } from "@/chat/mcp/tool-name";
import { isToolInputError } from "@/chat/tool-support/tool-input-error";
import type { TurnMcp } from "./mcp";
import type { TurnRequester } from "./requester";
import type { TurnContextDeps } from "./turn-context";

const MCP_SIGN_IN_TOOLS = new Set(["searchMcpTools", "callMcpTool"]);

export type McpSignIn = {
  waiter: SignInWaiter;
  input: Pick<
    McpAuthOrchestrationInput,
    "coreTurn" | "destination" | "channelId" | "threadTs" | "authorization"
  >;
};

export async function openMcpSignIn(
  deps: SignInDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  turnRequester: TurnRequester,
  {
    waitsForSignIn,
    destination,
  }: {
    waitsForSignIn: boolean;
    destination: Destination;
  },
): Promise<McpSignIn | undefined> {
  const waiter = await signInWaiter(
    deps,
    turnRequester,
    async () => waitsForSignIn,
  );
  if (!waiter || turnRequester.requester.payload.authorIsBot) {
    return undefined;
  }
  const { source, actor, userId } = waiter;
  return {
    waiter,
    input: {
      coreTurn: coreMcpTurn(deps, turn, userId),
      destination,
      channelId:
        destination.platform === "slack" ? destination.channelId : undefined,
      threadTs: source.kind === "slack" ? source.threadTs : undefined,
      authorization: signInAuthorization(deps, turn, { actor, userId }),
    },
  };
}

export function withMcpAuthGate(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  mcp: Pick<TurnMcp, "pendingSignIn">,
  name: string,
  tool: ToolDefinition,
): ToolDefinition {
  if (!MCP_SIGN_IN_TOOLS.has(name)) return tool;
  return {
    ...tool,
    async execute(args, context) {
      const result = await tool.execute(args, context);
      const provider = callProvider(name, args);
      const signIn = provider ? mcp.pendingSignIn(provider) : undefined;
      return signIn
        ? await signInWait(deps, turn, signIn, result.details)
        : result;
    },
  };
}

export function withPluginMcpSignIn(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  mcp: Pick<TurnMcp, "pendingSignIn">,
  plugin: string | undefined,
  tool: ToolDefinition,
): ToolDefinition {
  if (!plugin) return tool;
  return {
    ...tool,
    async execute(args, context) {
      try {
        return await tool.execute(args, context);
      } catch (error) {
        const signIn = mcp.pendingSignIn(plugin);
        if (!signIn || !isToolInputError(error)) throw error;
        return await signInWait(deps, turn, signIn);
      }
    },
  };
}

async function signInWait(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  { pause, waiter }: NonNullable<ReturnType<TurnMcp["pendingSignIn"]>>,
  details?: ToolResult["details"],
): Promise<ToolResult> {
  return await signInWaitResult(deps, turn, {
    actor: waiter.actor,
    provider: pause.provider,
    providerLabel: pause.providerDisplayName,
    request: pause.requestText ?? "",
    reused: pause.disposition === "link_already_sent",
    reason: signInWaitReason("mcp", pause.provider, waiter.userId),
    details,
  });
}

function callProvider(name: string, args: unknown): string | undefined {
  const parsed = mcpCallArgsSchema.safeParse(args);
  if (!parsed.success) return undefined;
  const { provider, tool_name } = parsed.data;
  if (name === "searchMcpTools") return provider;
  return tool_name === undefined
    ? undefined
    : parseMcpProviderFromToolName(tool_name);
}

const mcpCallArgsSchema = z.object({
  provider: z.string().optional(),
  tool_name: z.string().optional(),
});

function coreMcpTurn(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  actorId: string,
): CoreMcpTurn {
  return {
    threadId: turn.threadId,
    turnId: turn.turnId,
    async reusableLink(provider) {
      const link = await reusableLink(deps, turn, {
        kind: "mcp",
        actorId,
        provider,
      });
      return link?.authSessionId
        ? { authSessionId: link.authSessionId, expiresAtMs: link.expiresAtMs }
        : undefined;
    },
  };
}
