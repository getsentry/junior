import {
  deleteLegacyWebAuthorization,
  deleteWebAuthorization,
  getWebAuthorization,
} from "@/threads/web-authorization";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import type { AuthorizationKind } from "@/threads/history";
import { mapBounded } from "@/fan-out";
import type { TurnEndedMessage } from "@/core/turn/ended";
import type { HostEngineContext } from "@/turn-records/scheduling";

export async function endOpenSignIns(
  ctx: Pick<HostEngineContext, "executor" | "state">,
  { threadId, turnId }: TurnEndedMessage,
): Promise<void> {
  const requests = await openRequests(ctx, threadId, turnId);
  if (requests.size === 0) return;
  await mapBounded([...requests.values()], (request) =>
    closeWebPrompt(ctx, { ...request, threadId, turnId }),
  );
}

type OpenRequest = {
  actorId: string;
  kind: AuthorizationKind;
  provider: string;
};

async function openRequests(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  turnId: string,
): Promise<Map<string, OpenRequest>> {
  const store = createSqlThreadEventStore(executor, state);
  const [requested, completed] = await Promise.all([
    store.loadEventsOfType(threadId, "authorization_requested"),
    store.loadEventsOfType(threadId, "authorization_completed"),
  ]);
  const completedAt = new Map<string, number>();
  for (const { data, seq } of completed) {
    if (data.type === "authorization_completed") {
      completedAt.set(data.authorizationId, seq);
    }
  }
  const requests = new Map<string, OpenRequest>();
  for (const { data, seq } of requested) {
    if (
      data.type === "authorization_requested" &&
      data.turnId === turnId &&
      (completedAt.get(data.authorizationId) ?? -1) < seq
    ) {
      requests.set(`${data.actorId}:${data.kind}:${data.provider}`, {
        actorId: data.actorId,
        kind: data.kind,
        provider: data.provider,
      });
    }
  }
  return requests;
}

async function closeWebPrompt(
  ctx: Pick<HostEngineContext, "state">,
  args: OpenRequest & { threadId: string; turnId: string },
): Promise<void> {
  const prompt = await getWebAuthorization(ctx, args);
  if (prompt && (!prompt.turnId || prompt.turnId === args.turnId)) {
    await deleteWebAuthorization(ctx, args);
  } else {
    await deleteLegacyWebAuthorization(ctx, args);
  }
}
