import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isUserActor } from "@/chat/actor";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import { hasRequiredOAuthScope } from "@/chat/credentials/oauth-scope";
import { credentialUserIds } from "@/chat/credentials/owner";
import { hasNewSignInTokens } from "@/chat/credentials/sign-in-tokens";
import { captureAuthorization } from "@/chat/oauth-authorization";
import { formatProviderLabel } from "@/chat/oauth-flow";
import type { PluginDefinition } from "@/chat/plugins/types";
import { extendWait, waitsOnAny } from "@/core/turn/wait-state";
import { mapBounded } from "@/fan-out";
import { throwApiError } from "@/operations/http";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { createThreadAccessReader } from "@/threads/access";
import type { AuthorizationKind } from "@/threads/history";
import { isPersonSource } from "@/threads/kind-behavior";
import { deleteWebAuthorization } from "@/threads/web-authorization";
import {
  sendPluginLink,
  SIGN_IN_WAIT_MS,
  signInWaitReason,
} from "@/turn-steps/auth-gate";
import { resumeSignInTurn } from "@/turn-steps/auth-callback";
import { findTurnRequester } from "@/turn-steps/requester";

export type SignInRequestKey = {
  threadId: string;
  turnId: string;
  kind: AuthorizationKind;
  provider: string;
};

export type SignInRequest = SignInRequestKey & {
  label: string;
  threadTitle?: string;
  requestedAtMs: number;
};

type SignIn = {
  kind: AuthorizationKind;
  plugin: PluginDefinition;
  userId: string;
};

type WaitingSignIn = SignInRequestKey & {
  userId: string;
  plugin: PluginDefinition;
  scope?: string | undefined;
  requestedAtMs: number;
};

function signInKinds({ manifest }: PluginDefinition): AuthorizationKind[] {
  return manifest.oauth ? ["plugin"] : [];
}

function viewerSignIns(
  app: Pick<AppContext, "catalog">,
  viewer: User,
  only?: Pick<SignInRequestKey, "kind" | "provider">,
): Map<string, SignIn> {
  const userIds = credentialUserIds(viewer);
  const signIns = new Map<string, SignIn>();
  for (const plugin of app.catalog.getProviders()) {
    const provider = plugin.manifest.name;
    for (const kind of signInKinds(plugin)) {
      if (only && (only.kind !== kind || only.provider !== provider)) continue;
      for (const userId of userIds) {
        signIns.set(signInWaitReason(kind, provider, userId), {
          kind,
          plugin,
          userId,
        });
      }
    }
  }
  return signIns;
}

async function findWaitingSignIns(
  app: Pick<AppContext, "catalog" | "sql" | "stores">,
  viewer: User,
  only?: SignInRequestKey,
): Promise<Array<WaitingSignIn & { threadTitle: string | null }>> {
  const signIns = viewerSignIns(app, viewer, only);
  if (signIns.size === 0) return [];
  const turns = await app.sql
    .db()
    .select({
      threadId: juniorTurns.threadId,
      turnId: juniorTurns.id,
      waitReasons: juniorTurns.waitReasons,
      threadTitle: juniorThreads.title,
    })
    .from(juniorTurns)
    .innerJoin(juniorThreads, eq(juniorThreads.threadId, juniorTurns.threadId))
    .where(
      and(
        waitsOnAny([...signIns.keys()]),
        only ? eq(juniorTurns.threadId, only.threadId) : undefined,
        only ? eq(juniorTurns.id, only.turnId) : undefined,
      ),
    )
    .orderBy(desc(juniorTurns.createdAt));
  const waits = await mapBounded(turns, async (turn) => {
    const requests = await app.stores.events.loadEventsOfType(
      turn.threadId,
      "authorization_requested",
    );
    return (turn.waitReasons ?? []).flatMap((reason) => {
      const signIn = signIns.get(reason);
      if (!signIn) return [];
      const request = requests
        .filter(
          ({ data }) =>
            data.type === "authorization_requested" &&
            data.turnId === turn.turnId &&
            data.kind === signIn.kind &&
            data.provider === signIn.plugin.manifest.name &&
            data.actorId === signIn.userId,
        )
        .at(-1);
      if (request?.data.type !== "authorization_requested") return [];
      return [
        {
          threadId: turn.threadId,
          turnId: turn.turnId,
          threadTitle: turn.threadTitle,
          kind: signIn.kind,
          provider: signIn.plugin.manifest.name,
          plugin: signIn.plugin,
          userId: signIn.userId,
          scope: request.data.scope,
          requestedAtMs: request.createdAtMs,
        },
      ];
    });
  });
  return waits.flat();
}

export async function listSignInRequests(
  app: Pick<AppContext, "catalog" | "sql" | "stores">,
  viewer: User,
): Promise<SignInRequest[]> {
  const waits = await findWaitingSignIns(app, viewer);
  const access = await createThreadAccessReader(
    app.sql.db(),
    viewer,
  )(waits.map((wait) => wait.threadId));
  return waits.map((wait) => ({
    threadId: wait.threadId,
    turnId: wait.turnId,
    kind: wait.kind,
    provider: wait.provider,
    label: formatProviderLabel(app, wait.provider),
    ...(wait.threadTitle && access.get(wait.threadId)?.canViewPrivateContent
      ? { threadTitle: wait.threadTitle }
      : undefined),
    requestedAtMs: wait.requestedAtMs,
  }));
}

export async function findSignInRequest(
  app: Pick<AppContext, "catalog" | "sql" | "stores">,
  viewer: User,
  key: SignInRequestKey,
): Promise<WaitingSignIn | undefined> {
  return (await findWaitingSignIns(app, viewer, key))[0];
}

async function isConnected(
  app: AppContext,
  wait: WaitingSignIn,
): Promise<boolean> {
  const tokens = await createUserTokenStore(app).get(
    wait.userId,
    wait.provider,
  );
  return (
    tokens !== undefined &&
    hasRequiredOAuthScope(
      tokens.scope,
      wait.scope ?? wait.plugin.manifest.oauth?.scope,
    ) &&
    (await hasNewSignInTokens(app, wait, tokens.accessToken))
  );
}

async function startSignIn(
  app: AppContext,
  wait: WaitingSignIn,
): Promise<string> {
  const turn = { threadId: wait.threadId, turnId: wait.turnId };
  const deps = { app, executor: app.sql };
  const { requester, credentialContext } = await findTurnRequester(deps, turn);
  if (credentialUserSubjectId(credentialContext) !== wait.userId) {
    throwApiError(404, "Sign-in request not found.");
  }
  const { actor } = requester.payload;
  const { source } = requester;
  if (!isUserActor(actor) || !isPersonSource(source)) {
    throw new Error(`Turn ${wait.turnId} has no person to sign in`);
  }
  const authorization = captureAuthorization();
  const sent = await sendPluginLink(
    deps,
    turn,
    {
      userId: wait.userId,
      actor,
      source,
      provider: wait.provider,
      scope: wait.scope,
      authorization: () => authorization,
    },
    { reuse: false },
  );
  if (typeof sent === "string") throw new Error(sent);
  return authorization.url();
}

export async function connectSignInRequest(
  app: AppContext,
  wait: WaitingSignIn,
): Promise<
  { status: "resumed" } | { status: "redirect"; authorizationUrl: string }
> {
  if (await isConnected(app, wait)) {
    const turn = { threadId: wait.threadId, turnId: wait.turnId };
    await resumeSignInTurn(app, app.engine, turn, {
      kind: wait.kind,
      provider: wait.provider,
      userId: wait.userId,
    });
    await deleteWebAuthorization(app, {
      ...turn,
      actorId: wait.userId,
      kind: wait.kind,
      provider: wait.provider,
    });
    return { status: "resumed" };
  }
  const authorizationUrl = await startSignIn(app, wait);
  await extendWait(app.engine, wait, SIGN_IN_WAIT_MS);
  return { status: "redirect", authorizationUrl };
}
