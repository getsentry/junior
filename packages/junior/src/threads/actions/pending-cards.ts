import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { StateAdapter } from "chat";
import type { User } from "@sentry/junior-plugin-api";
import { and, inArray, or, sql } from "drizzle-orm";
import { readLiveAnnotations } from "@/chat/object-cards/live-annotations";
import { listThreadAnnotations } from "@/threads/annotations";
import { readIdentityByIdFromSql } from "@/chat/identities/viewer";
import { juniorThreads } from "@/db/schema";
import { topLevelThread } from "@/threads/sql/listed";
import { isSpaceRoot } from "@/threads/sql/space-root";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";
import type { ThreadEventStore } from "@/threads/history";
import { mapBounded } from "@/fan-out";
import type { EngineContext } from "@/core/engine-context";
import { turnAgentUpdateSenders } from "@/turn-records/message-sender";
import {
  readMessageCardRefs,
  removedCardSchema,
  resolveMessageCards,
  type MessageCard,
  type MessageCardRef,
} from "@/threads/cards";

type CardSources = {
  events: Pick<ThreadEventStore, "loadByIdempotencyKey" | "query">;
  executor: EngineContext["executor"];
  state: StateAdapter;
};

interface CardSelection {
  cards: Map<string, MessageCardRef>;
  deleted: Set<string>;
}

async function selectTurnCards(
  events: CardSources["events"],
  threadId: string,
  selection: CardSelection,
  beforeSeq?: number,
): Promise<string | undefined> {
  /* oxlint-disable no-await-in-loop -- Each page starts before the oldest event of the page before. */
  while (true) {
    const page = await events.query(threadId, {
      beforeSeq,
      limit: 100,
      types: ["tool_result", "message", "turn_started"],
    });
    for (const event of [...page.events].reverse()) {
      const data = event.data;
      if (data.type === "turn_started") return data.turnId;
      if (data.type === "message" && data.role === "assistant")
        return undefined;
      if (
        data.type !== "tool_result" ||
        data["isError"] ||
        typeof data["toolName"] !== "string"
      )
        continue;
      const details = data["details"];
      if (typeof details !== "object" || details === null) continue;
      if ("timed_out" in details && details.timed_out === true) continue;
      if ("removedCards" in details && Array.isArray(details.removedCards)) {
        for (const ref of removedCardSchema
          .array()
          .parse(details.removedCards)) {
          selection.deleted.add(JSON.stringify([ref.plugin, ref.key]));
        }
      }
      for (const card of readMessageCardRefs(details)) {
        const key = JSON.stringify([card.plugin, card.key]);
        if (!selection.deleted.has(key) && !selection.cards.has(key)) {
          selection.cards.set(key, card);
        }
      }
    }
    if (!page.hasOlder || page.events.length === 0) return undefined;
    beforeSeq = page.events[0]!.seq;
  }
  /* oxlint-enable no-await-in-loop */
}

async function selectChildResultCards(
  { events, executor }: CardSources,
  turn: { turnId: string; seq: number },
  selection: CardSelection,
): Promise<void> {
  const senders = await turnAgentUpdateSenders({ executor }, turn);
  senders.reverse();
  const terminals = await mapBounded(senders, (sender) =>
    events.loadByIdempotencyKey(
      sender.threadId,
      `turn:${sender.turnId}:terminal`,
    ),
  );
  for (const [index, sender] of senders.entries()) {
    const terminal = terminals[index];
    // oxlint-disable-next-line no-await-in-loop -- Newer child results select cards first.
    await selectTurnCards(events, sender.threadId, selection, terminal?.seq);
  }
}

async function readThreadOwner(
  app: Pick<BaseContext, "sql" | "state"> & Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<User | undefined> {
  const db = app.sql.db();
  const spaceRoots = db
    .select({ threadId: juniorThreads.threadId })
    .from(juniorThreads)
    .where(isSpaceRoot(juniorThreads));
  const [row] = await db
    .select({ identityId: juniorThreads.actorIdentityId })
    .from(juniorThreads)
    .where(
      and(
        sql<boolean>`${juniorThreads.threadId} in ${threadAncestorsOrSelf(sql`${threadId}`)}`,
        or(topLevelThread(), inArray(juniorThreads.parentThreadId, spaceRoots)),
      ),
    )
    .orderBy(isSpaceRoot(juniorThreads))
    .limit(1);
  return row?.identityId
    ? (await readIdentityByIdFromSql(app, db, row.identityId))?.user
    : undefined;
}

export async function selectMessageCardRefs(
  sources: CardSources,
  threadId: string,
  beforeSeq: number,
): Promise<MessageCardRef[]> {
  const selection: CardSelection = { cards: new Map(), deleted: new Set() };
  const turnId = await selectTurnCards(
    sources.events,
    threadId,
    selection,
    beforeSeq,
  );
  if (turnId) {
    await selectChildResultCards(
      sources,
      { turnId, seq: beforeSeq },
      selection,
    );
  }
  return [...selection.cards.values()].reverse();
}

export async function loadPendingMessageCards(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    PluginsContext,
  threadId: string,
  beforeSeq: number,
): Promise<MessageCard[]> {
  const refs = await selectMessageCardRefs(
    { events: app.stores.events, executor: app.sql, state: app.state },
    threadId,
    beforeSeq,
  );
  if (refs.length === 0) return [];
  const selected = new Set(
    refs.map((ref) => JSON.stringify([ref.plugin, ref.key])),
  );
  const annotations = (
    await listThreadAnnotations(app.sql.db(), threadId)
  ).filter(
    (annotation) =>
      annotation.kind === "object" &&
      selected.has(JSON.stringify([annotation.plugin, annotation.key])),
  );
  return resolveMessageCards(
    refs,
    annotations.length > 0
      ? await readLiveAnnotations(
          app,
          await readThreadOwner(app, threadId),
          annotations,
          "title",
        )
      : [],
  );
}
