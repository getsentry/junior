import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { User } from "@sentry/junior-plugin-api";
import { and, inArray, or, sql } from "drizzle-orm";
import { readLiveAnnotations } from "@/api/objects/live-annotations";
import { listThreadAnnotations } from "@/chat/plugins/annotations";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { juniorThreads } from "@/db/schema";
import { topLevelThread } from "@/threads/sql/listed";
import { isSpaceRoot } from "@/spaces/tree-space";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";
import type { ThreadEventStore } from "@/threads/history";
import { listChildMessages } from "@/chat/child-agents/child-message";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { mapBounded } from "@/fan-out";
import type { EngineContext } from "@/core/engine-context";
import { compat__inputMessageSenders } from "@/turn-steps/compat__message-senders";
import {
  readMessageCardRefs,
  removedCardSchema,
  resolveMessageCards,
  type MessageCard,
  type MessageCardRef,
} from "./cards";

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
  conversationId: string,
  selection: CardSelection,
  beforeSeq?: number,
): Promise<string[]> {
  /* oxlint-disable no-await-in-loop -- Each page starts before the oldest event of the page before. */
  while (true) {
    const page = await events.query(conversationId, {
      beforeSeq,
      limit: 100,
      types: ["tool_result", "message", "turn_started"],
    });
    for (const event of [...page.events].reverse()) {
      const data = event.data;
      if (data.type === "turn_started") return data.inputMessageIds;
      if (data.type === "message" && data.role === "assistant") return [];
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
    if (!page.hasOlder || page.events.length === 0) return [];
    beforeSeq = page.events[0]!.seq;
  }
  /* oxlint-enable no-await-in-loop */
}

async function selectChildResultCards(
  { events, executor, state }: CardSources,
  conversationId: string,
  inputMessageIds: readonly string[],
  selection: CardSelection,
): Promise<void> {
  if (inputMessageIds.length === 0) return;
  const [work, coreSenders] = await Promise.all([
    getThreadWorkState({ state, conversationId }),
    compat__inputMessageSenders({ executor }, inputMessageIds),
  ]);
  const messages = listChildMessages(inputMessageIds, {
    ...work?.execution.messageSenders,
    ...coreSenders,
  });
  messages.reverse();
  const terminals = await mapBounded(messages, ({ sender }) =>
    events.loadByIdempotencyKey(
      sender.conversationId,
      `turn:${sender.turnId}:terminal`,
    ),
  );
  for (const [index, message] of messages.entries()) {
    const terminal = terminals[index];
    // oxlint-disable-next-line no-await-in-loop -- Newer child results select cards first.
    await selectTurnCards(
      events,
      message.sender.conversationId,
      selection,
      terminal?.seq,
    );
  }
}

async function readThreadOwner(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
): Promise<User | undefined> {
  const db = app.sql.db();
  const spaceRoots = db
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(isSpaceRoot(juniorThreads));
  const [row] = await db
    .select({ identityId: juniorThreads.actorIdentityId })
    .from(juniorThreads)
    .where(
      and(
        sql<boolean>`${juniorThreads.conversationId} in ${threadAncestorsOrSelf(sql`${conversationId}`)}`,
        or(
          topLevelThread(),
          inArray(juniorThreads.parentConversationId, spaceRoots),
        ),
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
  conversationId: string,
  beforeSeq?: number,
): Promise<MessageCardRef[]> {
  const selection: CardSelection = { cards: new Map(), deleted: new Set() };
  const inputMessageIds = await selectTurnCards(
    sources.events,
    conversationId,
    selection,
    beforeSeq,
  );
  await selectChildResultCards(
    sources,
    conversationId,
    inputMessageIds,
    selection,
  );
  return [...selection.cards.values()].reverse();
}

export async function loadPendingMessageCards(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  beforeSeq?: number,
): Promise<MessageCard[]> {
  const refs = await selectMessageCardRefs(
    { events: app.stores.events, executor: app.sql, state: app.state },
    conversationId,
    beforeSeq,
  );
  if (refs.length === 0) return [];
  const selected = new Set(
    refs.map((ref) => JSON.stringify([ref.plugin, ref.key])),
  );
  const annotations = (
    await listThreadAnnotations(app.sql.db(), conversationId)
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
          await readThreadOwner(app, conversationId),
          annotations,
          "title",
        )
      : [],
  );
}
