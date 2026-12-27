import type { User } from "@sentry/junior-plugin-api";
import { desc, eq } from "drizzle-orm";
import type * as z from "zod";
import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import { credentialUserIds } from "@/chat/credentials/owner";
import { formatProviderLabel } from "@/chat/oauth-flow";
import { waitsOnAny } from "@/core/turn/wait-state";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { createThreadAccessReader } from "@/threads/access";
import { readFirstHumanMessageTexts } from "@/threads/first-message";
import type { AuthorizationKind } from "@/threads/history";
import { fallbackShortTitle } from "@/threads/short-title";
import { signInWaitReason } from "@/turn-steps/auth-gate";
import type { signInRequestSchema } from "./schema/sign-in-request";

type SignInRequest = z.output<typeof signInRequestSchema>;

const KINDS: AuthorizationKind[] = ["plugin", "mcp"];

function viewerWaitReasons(
  app: Pick<EngineAppContext, "catalog">,
  viewer: User,
): Map<string, Pick<SignInRequest, "kind" | "provider">> {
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
                { kind, provider },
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
