import type { Destination } from "@sentry/junior-plugin-api";
import type {
  CoreMcpTurn,
  McpAuthOrchestrationInput,
} from "@/chat/services/mcp-auth-orchestration";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  signInWaiter,
  signInAuthorization,
  reusableLink,
  type SignInDeps,
  type SignInWaiter,
} from "./auth-gate";
import type { TurnRequester } from "./requester";
import type { TurnContextDeps } from "./turn-context";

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
  const channelId =
    destination.platform === "slack" ? destination.channelId : undefined;
  const threadTs = source.kind === "slack" ? source.threadTs : undefined;
  return {
    waiter,
    input: {
      coreTurn: coreMcpTurn(deps, turn, userId),
      destination,
      channelId,
      threadTs,
      authorization: signInAuthorization(deps, turn, {
        actor,
        channelId,
        threadTs,
        userId,
      }),
    },
  };
}

function coreMcpTurn(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  actorId: string,
): CoreMcpTurn {
  return {
    threadId: turn.threadId,
    turnId: turn.turnId,
    async reusableLink(provider, scope) {
      const link = await reusableLink(deps, turn, {
        kind: "mcp",
        actorId,
        provider,
        scope,
      });
      return link?.authSessionId
        ? { authSessionId: link.authSessionId, expiresAtMs: link.expiresAtMs }
        : undefined;
    },
  };
}
