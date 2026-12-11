import type { User } from "@sentry/junior-plugin-api";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase } from "@/db/db";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { juniorThreadEvents } from "@/db/schema";
import { resolveMentions } from "@/api/mentions";
import {
  THREAD_OUTLINE_TEXT_LENGTH,
  type ThreadOutline,
} from "./schema/outline";
import { readThreadAccessFromSql } from "./access";
import { reportParentAgentInput } from "./events";

const payload = juniorThreadEvents.payload;

/**
 * List the person messages of a whole Conversation, each with its author and
 * the start of Junior's reply, for the dashboard outline. The dashboard transcript loads
 * only the latest pages, so the outline cannot build its items from the
 * loaded rows alone.
 *
 * It uses the same rules as the transcript: Event messages are not person
 * messages, and a message that does not mention Junior is thread context.
 * The cost grows with the messages, not all events.
 */
export async function readThreadOutline(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  conversationId: string,
  options: { viewer?: User } = {},
): Promise<ThreadOutline | undefined> {
  const db = app.sql.db();
  const access = (
    await readThreadAccessFromSql(db, [conversationId], options.viewer)
  ).get(conversationId);
  if (!access) return undefined;
  if (!access.canViewPrivateContent) return { items: [] };

  const [rows, replies] = await Promise.all([
    readMessages(
      db,
      conversationId,
      "user",
      sql`${payload}->'meta'->>'eventType' is null`,
      sql`coalesce(${payload}->'meta'->>'explicitMention', 'true') <> 'false'`,
    ),
    readMessages(db, conversationId, "assistant"),
  ]);
  const items: ThreadOutline["items"] = rows.flatMap((row) => {
    const text = withoutCutToken(row.text).trim();
    if (!text) return [];
    return [
      {
        createdAt: row.createdAt.toISOString(),
        seq: row.seq,
        text,
        // The same author rule as the transcript events.
        ...(row.authorIdentityId && row.authorIdentityId !== SYSTEM_IDENTITY_ID
          ? { actorIdentityId: row.authorIdentityId }
          : undefined),
        // The same parent agent rule as the transcript events.
        ...reportParentAgentInput(row),
      },
    ];
  });
  // Like the transcript, an item's reply is the last Junior text before
  // the next item.
  let itemIndex = -1;
  for (const reply of replies) {
    while (items[itemIndex + 1] && items[itemIndex + 1]!.seq < reply.seq) {
      itemIndex += 1;
    }
    const text = withoutCutToken(reply.text).trim();
    if (itemIndex >= 0 && text) items[itemIndex]!.reply = text;
  }

  const tenantId = (
    await loadThreadSlackTenantIds(app.sql, [conversationId])
  ).get(conversationId);
  const mentions = await resolveMentions(
    app,
    app.sql,
    items.map((item) => ({ tenantId, texts: [item.text, item.reply] })),
  );
  return {
    items: items.map((item, index) =>
      mentions[index]!.length > 0
        ? { ...item, mentions: mentions[index]! }
        : item,
    ),
  };
}

/**
 * Read the cut text of one role's messages in seq order. The
 * `message_role_seq_idx` index reads only these messages, in that order.
 */
function readMessages(
  db: JuniorDatabase,
  conversationId: string,
  role: "assistant" | "user",
  ...filters: SQL[]
) {
  return db
    .select({
      agentInvocationId: sql<
        string | null
      >`${payload}->'meta'->>'agentInvocationId'`,
      authorIdentityId: sql<
        string | null
      >`coalesce(${payload}->>'authorIdentityId', ${juniorThreadEvents.actorIdentityId})`,
      authorUserId: sql<string | null>`${payload}->'meta'->'author'->>'userId'`,
      createdAt: juniorThreadEvents.createdAt,
      messageId: sql<string>`${payload}->>'messageId'`,
      seq: juniorThreadEvents.seq,
      text: sql<string>`coalesce(left(${payload}->>'text', ${THREAD_OUTLINE_TEXT_LENGTH}), '')`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        // A literal, not a parameter: a generic plan can use the partial
        // index only when the query states its predicate.
        sql`${juniorThreadEvents.type} = 'message'`,
        sql`${payload}->>'role' = ${role}`,
        ...filters,
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
}

/**
 * Repair a Slack token that the length cut split. A cut mention, such as
 * `<@U12`, cannot resolve, so it is dropped. A cut link keeps its URL text,
 * so a message that is only a long link still has a title.
 */
function withoutCutToken(text: string): string {
  return text.length < THREAD_OUTLINE_TEXT_LENGTH
    ? text
    : text.replace(/<([^<>]*)$/, (_, token: string) =>
        /^[@#!]/.test(token) ? "" : token.split("|")[0]!,
      );
}
