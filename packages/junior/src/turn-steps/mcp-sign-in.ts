// An MCP provider that needs the person's sign-in waits as a plugin does.
// Main's orchestration sends the private link, which names the core Turn, and
// records the request as an event. The MCP tool call that asked then waits on
// `auth:mcp:<provider>:<userId>` until the link expires.
import type { Destination } from "@sentry/junior-plugin-api";
import { and, eq, ne } from "drizzle-orm";
import * as z from "zod";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { createWebAuthorization } from "@/chat/conversations/web-authorization";
import { authorizationId } from "@/chat/oauth-authorization";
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

/** The MCP tools whose calls connect a provider, and so can wait. */
const MCP_SIGN_IN_TOOLS = new Set(["searchMcpTools", "callMcpTool"]);

/** A step's MCP sign-in, for a person whose Turn can wait for it. */
export type McpSignIn = {
  waiter: SignInWaiter;
  input: Pick<
    McpAuthOrchestrationInput,
    "coreTurn" | "destination" | "channelId" | "threadTs" | "authorization"
  >;
};

/**
 * The step's MCP sign-in, when main lets the Turn wait for one: the same rule
 * as a plugin's, and main disables it for a bot author.
 */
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
  if (!("userId" in waiter) || turnRequester.requester.payload.authorIsBot) {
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

/**
 * Wraps an MCP tool: a call whose provider asked the person to sign in gives
 * a result that waits for it. Calls to other providers keep their results.
 */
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

// The result that waits for the step's MCP sign-in, with its thread notice.
async function signInWait(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  { pause, waiter }: NonNullable<ReturnType<TurnMcp["pendingSignIn"]>>,
  details?: ToolResult["details"],
): Promise<ToolResult> {
  const request = await newestRequest(deps, turn, pause.provider, waiter);
  if (request?.expiresAtMs === undefined) {
    throw new Error(
      `The MCP sign-in for "${pause.provider}" recorded no request`,
    );
  }
  return await signInWaitResult(deps, turn, {
    actor: waiter.actor,
    providerLabel: pause.providerDisplayName,
    request: pause.requestText ?? "",
    reused: pause.disposition === "link_already_sent",
    reason: signInWaitReason("mcp", pause.provider, waiter.userId),
    untilMs: request.expiresAtMs,
    details,
  });
}

/**
 * The wait for a restored provider's sign-in, before the step's model
 * request, as main pauses before its prompt.
 */
export async function mcpWaitBeforeRequest(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  mcp: Pick<TurnMcp, "restoreSignIn" | "pendingSignIn">,
): Promise<TurnWait | undefined> {
  const provider = mcp.restoreSignIn();
  const signIn = provider ? mcp.pendingSignIn(provider) : undefined;
  const waits = signIn && (await signInWait(deps, turn, signIn)).waits;
  return waits && { reasons: [waits.reason], untilMs: waits.untilMs };
}

// The provider that an MCP call names: searchMcpTools' `provider`, or the
// prefix of callMcpTool's `tool_name`.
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

// The Turn's newest request for `provider`, read once per step, whose
// attempt a link can reuse. Main reuses only the pending auth that its run
// started with (chat/agent/tools.ts:456), not a link that the run sent.
function coreMcpTurn(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  userId: string,
): CoreMcpTurn {
  const atStepStart = new Map<string, ReturnType<typeof newestRequest>>();
  return {
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    pendingAuth: async (provider) => {
      const read =
        atStepStart.get(provider) ??
        newestRequest(deps, turn, provider, { userId });
      atStepStart.set(provider, read);
      const request = await read;
      return request?.authSessionId
        ? {
            kind: "mcp",
            authSessionId: request.authSessionId,
            provider,
            actorId: userId,
            sessionId: turn.turnId,
            linkSentAtMs: request.createdAtMs,
          }
        : undefined;
    },
  };
}

async function newestRequest(
  { app, executor }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  provider: string,
  { userId }: Pick<SignInWaiter, "userId">,
) {
  const id = authorizationId({ kind: "mcp", provider, sessionId: turn.turnId });
  const events = await createSqlConversationEventStore(
    executor,
    app.state,
  ).loadEventsOfType(turn.conversationId, "authorization_requested");
  return events
    .flatMap(({ data, createdAtMs }) =>
      data.type === "authorization_requested" &&
      data.authorizationId === id &&
      data.actorId === userId
        ? [{ ...data, createdAtMs }]
        : [],
    )
    .at(-1);
}

/**
 * The MCP providers that another Turn of the Conversation waits to sign in
 * to. Restore skips them, as main skips its pending provider, so an
 * unrelated Turn does not wait on that sign-in too.
 */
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
