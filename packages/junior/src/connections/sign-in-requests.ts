import {
  auth,
  extractWWWAuthenticateParams,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { Source, User } from "@sentry/junior-plugin-api";
import { desc, eq } from "drizzle-orm";
import type * as z from "zod";
import { webActorFromUser } from "@/chat/actor";
import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import { credentialUserIds } from "@/chat/credentials/owner";
import { PluginMcpClient } from "@/chat/mcp/client";
import { McpProviderError } from "@/chat/mcp/errors";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import {
  authorizationId,
  captureAuthorization,
} from "@/chat/oauth-authorization";
import { formatProviderLabel, startOAuthFlow } from "@/chat/oauth-flow";
import { fetchWithBoundedOAuthErrorBodies } from "@/chat/oauth-response";
import type { PluginDefinition } from "@/chat/plugins/types";
import { waitsOnAny } from "@/core/turn/wait-state";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { createThreadAccessReader } from "@/threads/access";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import type { AuthorizationKind } from "@/threads/history";
import { fallbackShortTitle } from "@/threads/short-title";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { signInWaitReason } from "@/turn-steps/auth-gate";
import { createMcpSignInLink } from "./mcp-sign-in";
import type { signInRequestSchema } from "./schema/sign-in-request";

type SignInRequest = z.output<typeof signInRequestSchema>;
type SignIn = Pick<SignInRequest, "kind" | "provider"> & { userId: string };
type SignInWait = Awaited<ReturnType<typeof findViewerWaits>>[number];

const KINDS: AuthorizationKind[] = ["plugin", "mcp"];

function viewerWaitReasons(
  app: Pick<EngineAppContext, "catalog">,
  viewer: User,
): Map<string, SignIn> {
  const userIds = credentialUserIds(viewer);
  return new Map(
    app.catalog
      .getProviders()
      .flatMap(({ manifest: { name: provider } }) =>
        KINDS.flatMap((kind) =>
          userIds.map(
            (userId) =>
              [
                signInWaitReason(kind, provider, userId),
                { kind, provider, userId },
              ] as const,
          ),
        ),
      ),
  );
}

async function findViewerWaits(
  app: Pick<EngineAppContext, "catalog" | "sql">,
  viewer: User,
) {
  const signIns = viewerWaitReasons(app, viewer);
  const db = app.sql.db();
  const turns = await db
    .select({
      turnId: juniorTurns.id,
      threadId: juniorTurns.threadId,
      threadTitle: juniorThreads.title,
      waitReasons: juniorTurns.waitReasons,
    })
    .from(juniorTurns)
    .innerJoin(juniorThreads, eq(juniorThreads.threadId, juniorTurns.threadId))
    .where(waitsOnAny([...signIns.keys()]))
    .orderBy(desc(juniorTurns.createdAt));
  const access = await createThreadAccessReader(
    db,
    viewer,
  )(turns.map(({ threadId }) => threadId));
  return turns
    .filter(({ threadId }) => access.get(threadId)?.isParticipant)
    .flatMap(({ waitReasons, ...turn }) =>
      (waitReasons ?? []).flatMap((reason) => {
        const signIn = signIns.get(reason);
        return signIn ? [{ ...turn, ...signIn }] : [];
      }),
    );
}

export async function listSignInRequests(
  app: Pick<EngineAppContext, "catalog" | "sql">,
  viewer: User,
): Promise<SignInRequest[]> {
  const waits = await findViewerWaits(app, viewer);
  const firstTexts = await readFirstHumanMessageTexts(
    app.sql.db(),
    waits.map(({ threadId, threadTitle: title }) => ({ threadId, title })),
  );
  return waits.map(({ turnId, kind, provider, threadId, threadTitle }) => ({
    turnId,
    kind,
    provider,
    label: formatProviderLabel(app, provider),
    threadId,
    threadTitle:
      threadTitle ?? fallbackShortTitle(firstTexts.get(threadId) ?? ""),
  }));
}

async function readNewestRequest(
  app: Pick<EngineAppContext, "stores">,
  wait: SignInWait,
) {
  const id = authorizationId({ ...wait, sessionId: wait.turnId });
  const events = await app.stores.events.loadEventsOfType(
    wait.threadId,
    "authorization_requested",
  );
  return events
    .flatMap(({ data }) =>
      data.type === "authorization_requested" &&
      data.authorizationId === id &&
      data.actorId === wait.userId
        ? [data]
        : [],
    )
    .at(-1);
}

async function readResourceMetadataUrl(
  app: EngineAppContext,
  plugin: PluginDefinition,
): Promise<URL | undefined> {
  let resourceMetadataUrl: URL | undefined;
  const client = new PluginMcpClient(app, plugin, {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status === 401) {
        ({ resourceMetadataUrl } = extractWWWAuthenticateParams(response));
      }
      return response;
    },
  });
  try {
    await client.listTools();
  } catch (error) {
    if (!(error instanceof McpProviderError && error.status === 401)) {
      throw error;
    }
  } finally {
    await client.close();
  }
  return resourceMetadataUrl;
}

async function startMcpSignInForTurn(
  app: EngineAppContext,
  { userId, provider, threadId, turnId }: SignInWait,
  {
    source,
    scope,
    threadAuthSessionId,
  }: {
    source: Source | undefined;
    scope: string | undefined;
    threadAuthSessionId: string | undefined;
  },
): Promise<string> {
  const plugin = app.catalog.getDefinition(provider)!;
  const resourceMetadataUrl = await readResourceMetadataUrl(app, plugin);
  const authProvider = await createMcpOAuthClientProvider(app, {
    provider,
    userId,
    threadId,
    source,
    coreTurn: { threadId, turnId },
    threadAuthSessionId,
  });
  authProvider.tokens = async () => undefined;
  await auth(authProvider, {
    serverUrl: plugin.manifest.mcp!.url,
    scope,
    resourceMetadataUrl,
    fetchFn: fetchWithBoundedOAuthErrorBodies(),
  });
  return await createMcpSignInLink(app, authProvider.authSessionId);
}

export async function connectSignInRequest(
  app: EngineAppContext,
  viewer: User,
  key: Pick<SignInRequest, "turnId" | "kind" | "provider">,
): Promise<
  | { ok: true; authorizationUrl: string }
  | { ok: false; error: string }
  | undefined
> {
  const wait = (await findViewerWaits(app, viewer)).find(
    ({ turnId, kind, provider }) =>
      turnId === key.turnId && kind === key.kind && provider === key.provider,
  );
  if (!wait) return undefined;
  const { userId, provider, threadId, turnId } = wait;
  const request = await readNewestRequest(app, wait);
  const source = await findTurnRequesterSource(
    { executor: app.sql },
    { turnId },
  );
  if (wait.kind === "mcp") {
    return {
      ok: true,
      authorizationUrl: await startMcpSignInForTurn(app, wait, {
        source,
        scope: request?.scope,
        threadAuthSessionId: request?.authSessionId,
      }),
    };
  }
  const authorization = captureAuthorization();
  const started = await startOAuthFlow(app, provider, {
    actorId: userId,
    actor: webActorFromUser(viewer),
    source,
    scope: request?.scope,
    coreTurn: { threadId, turnId },
    authorization,
  });
  return started.ok
    ? { ok: true, authorizationUrl: authorization.url() }
    : started;
}
