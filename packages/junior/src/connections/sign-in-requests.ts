import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { credentialUserIds } from "@/chat/credentials/owner";
import { formatProviderLabel } from "@/chat/oauth-flow";
import type { PluginDefinition } from "@/chat/plugins/types";
import { waitsOnAny } from "@/core/turn/wait-state";
import { mapBounded } from "@/fan-out";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { createThreadAccessReader } from "@/threads/access";
import type { AuthorizationKind } from "@/threads/history";
import { signInWaitReason } from "@/turn-steps/auth-gate";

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
          userId: signIn.userId,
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
