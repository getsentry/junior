import type { Destination } from "@sentry/junior-plugin-api";
import { and, eq, ne } from "drizzle-orm";
import * as z from "zod";
import { createWebAuthorization } from "@/threads/web-authorization";
import type {
  CoreMcpTurn,
  McpAuthOrchestrationInput,
} from "@/chat/services/mcp-auth-orchestration";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import type { TurnWait } from "@/core/turn/step";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";
import {
  parseAuthWaitReason,
  signInWaiter,
  signInWaitReason,
  signInWaitResult,
  type SignInWaiter,
} from "./auth-gate";
import { parseMcpProviderFromToolName } from "@/chat/mcp/tool-name";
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
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  turnRequester: TurnRequester,
  {
    waitsForSignIn,
    destination,
  }: {
    waitsForSignIn: boolean;
    destination: Destination;
  },
): Promise<McpSignIn | undefined> {
  const waiter = await signInWaiter(turnRequester, async () => waitsForSignIn);
  if (!waiter || turnRequester.requester.payload.authorIsBot) {
    return undefined;
  }
  const { source, actor, userId } = waiter;
  return {
    waiter,
    input: {
      coreTurn: coreMcpTurn(turn),
      destination,
      channelId:
        destination.platform === "slack" ? destination.channelId : undefined,
      threadTs: source.kind === "slack" ? source.threadTs : undefined,
      authorization:
        actor.platform === "web"
          ? createWebAuthorization(deps.app, {
              actorId: userId,
              conversationId: turn.conversationId,
              turnId: turn.turnId,
            })
          : undefined,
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

async function signInWait(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  { pause, waiter }: NonNullable<ReturnType<TurnMcp["pendingSignIn"]>>,
  details?: ToolResult["details"],
): Promise<ToolResult> {
  return await signInWaitResult(deps, turn, {
    actor: waiter.actor,
    providerLabel: pause.providerDisplayName,
    request: pause.requestText ?? "",
    reused: pause.disposition === "link_already_sent",
    reason: signInWaitReason("mcp", pause.provider, waiter.userId),
    details,
  });
}

export async function mcpWaitBeforeRequest(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  mcp: Pick<TurnMcp, "restoreSignIn" | "pendingSignIn">,
): Promise<TurnWait | undefined> {
  const provider = mcp.restoreSignIn();
  const signIn = provider ? mcp.pendingSignIn(provider) : undefined;
  const waits = signIn && (await signInWait(deps, turn, signIn)).waits;
  return waits && { reasons: [waits.reason] };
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
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): CoreMcpTurn {
  return {
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    pendingAuth: async () => undefined,
  };
}

export async function providersAwaitingSignIn(
  { executor }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<Set<string>> {
  const turns = await executor
    .db()
    .select({ waitReasons: juniorTurns.waitReasons })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, turn.conversationId),
        ne(juniorTurns.id, turn.turnId),
        eq(juniorTurns.state, "waiting"),
      ),
    );
  return new Set(
    turns.flatMap(({ waitReasons }) =>
      (waitReasons ?? []).flatMap((reason) => {
        const parsed = parseAuthWaitReason(reason);
        return parsed?.kind === "mcp" ? [parsed.provider] : [];
      }),
    ),
  );
}
