import type { Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { isPersonSource, turnBehavior } from "@/threads/kind-behavior";
import { locationSchema } from "@/threads/location";
import { threadKindOf } from "@/threads/sql/thread-row";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";

export async function readTurnThread(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "threadId">,
  requester: { source: Source | undefined },
) {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      location: juniorThreads.location,
      parentThreadId: juniorThreads.parentThreadId,
      visibility: juniorThreads.visibility,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, turn.threadId));
  return {
    location: conversation?.location
      ? locationSchema.parse(conversation.location)
      : undefined,
    parentThreadId: conversation?.parentThreadId ?? undefined,
    visibility: conversation?.visibility ?? undefined,
    behavior: turnBehavior({
      kind: conversation
        ? threadKindOf(conversation.kind, conversation.parentThreadId)
        : "thread",
      hasParent: Boolean(conversation?.parentThreadId),
      personInput: requester.source ? isPersonSource(requester.source) : false,
    }),
  };
}
