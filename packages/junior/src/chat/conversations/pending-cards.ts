import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { User } from "@sentry/junior-plugin-api";
import { and, inArray, or, sql } from "drizzle-orm";
import { readLiveAnnotations } from "@/api/objects/live-annotations";
import { listConversationAnnotations } from "@/chat/plugins/annotations";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { juniorConversations } from "@/db/schema";
import { topLevelConversation } from "@/chat/conversations/sql/listed";
import { isSpaceRoot } from "@/chat/spaces/tree-space";
import { conversationAncestorsOrSelf } from "@/chat/conversations/sql/subtree";
import type { ConversationEventStore } from "@/chat/conversations/history";
import { listChildMessages } from "@/chat/child-agents/child-message";
import { getConversationWorkState } from "@/chat/task-execution/store";
import { mapBounded } from "@/chat/fan-out";
import type { EngineContext } from "@/core/engine-context";
import { compat__inputMessageSenders } from "@/turn-steps/compat__message-senders";
import {
  readMessageCardRefs,
  removedCardSchema,
  resolveMessageCards,
  type MessageCard,
  type MessageCardRef,
} from "./cards";

/** What card selection reads. */
type CardSources = {
  events: Pick<ConversationEventStore, "loadByIdempotencyKey" | "query">;
  executor: EngineContext["executor"];
  state: StateAdapter;
};

/** Card selections, newest first. A newer selection or removal wins. */
interface CardSelection {
  cards: Map<string, MessageCardRef>;
  deleted: Set<string>;
}

/**
 * Add the cards that tool results selected since the last visible assistant
 * Message or Turn start, scanning back from `beforeSeq`. Returns the input
 * message ids of the Turn start that ended the scan.
 */
async function selectTurnCards(
  events: CardSources["events"],
  conversationId: string,
  selection: CardSelection,
  beforeSeq?: number,
): Promise<string[]> {
  // Tools are committed before Delivery. A visible assistant Message consumes
  // the cards; a new Turn must not inherit cards from an earlier silent Turn.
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

/**
 * Add the cards of child agents whose replies or results started this Turn.
 * A child cannot reply to people, so its parent's reply delivers its cards.
 */
async function selectChildResultCards(
  { events, executor, state }: CardSources,
  conversationId: string,
  inputMessageIds: readonly string[],
  selection: CardSelection,
): Promise<void> {
  if (inputMessageIds.length === 0) return;
  // A core Turn's inputs keep their senders in their inbox rows.
  const [work, coreSenders] = await Promise.all([
    getConversationWorkState({ state, conversationId }),
    compat__inputMessageSenders({ executor }, inputMessageIds),
  ]);
  const messages = listChildMessages(inputMessageIds, {
    ...work?.execution.messageSenders,
    ...coreSenders,
  });
  messages.reverse();
  // The child records its terminal Turn event before it reports the result.
  const terminals = await mapBounded(messages, ({ sender }) =>
    events.loadByIdempotencyKey(
      sender.conversationId,
      `turn:${sender.turnId}:terminal`,
    ),
  );
  for (const [index, message] of messages.entries()) {
    const terminal = terminals[index];
    // A child's result can reach the parent before the child records the end
    // of its Turn. Then its cards are the newest ones.
    // oxlint-disable-next-line no-await-in-loop -- Newer child results select cards first.
    await selectTurnCards(
      events,
      message.sender.conversationId,
      selection,
      terminal?.seq,
    );
  }
}

// The person who started the root Conversation of this one, when Junior
// knows their User. In a Space that is the root's child, not the root: a
// thread moved into a Space keeps the person who started it, and only the
// root's own work reads as the Space's creator. System work, such as an
// Automation run, has none.
async function readConversationOwner(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  conversationId: string,
): Promise<User | undefined> {
  const db = app.sql.db();
  const spaceRoots = db
    .select({ conversationId: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(isSpaceRoot(juniorConversations));
  const [row] = await db
    .select({ identityId: juniorConversations.actorIdentityId })
    .from(juniorConversations)
    .where(
      and(
        sql<boolean>`${juniorConversations.conversationId} in ${conversationAncestorsOrSelf(sql`${conversationId}`)}`,
        or(
          topLevelConversation(),
          inArray(juniorConversations.parentConversationId, spaceRoots),
        ),
      ),
    )
    .orderBy(isSpaceRoot(juniorConversations))
    .limit(1);
  return row?.identityId
    ? (await readIdentityByIdFromSql(app, db, row.identityId))?.user
    : undefined;
}

/**
 * Select the references of the cards that a reply delivers: those of its
 * Turn's tool results since the last visible reply, and of the child results
 * that started the Turn, oldest first. A reply already in the history reads
 * only the events before its own, at `beforeSeq`.
 */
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

/**
 * Select undelivered cards and read each object once, with the access of
 * the person who started the Conversation. The delivered Message keeps
 * that copy. A card whose object cannot be read that way shows only the
 * stored title, the label, and the link.
 */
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
    await listConversationAnnotations(app.sql.db(), conversationId)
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
          await readConversationOwner(app, conversationId),
          annotations,
          "title",
        )
      : [],
  );
}
