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
        ...(row.authorIdentityId && row.authorIdentityId !== SYSTEM_IDENTITY_ID
          ? { actorIdentityId: row.authorIdentityId }
          : undefined),
        ...reportParentAgentInput(row),
      },
    ];
  });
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
        sql`${juniorThreadEvents.type} = 'message'`,
        sql`${payload}->>'role' = ${role}`,
        ...filters,
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
}

function withoutCutToken(text: string): string {
  return text.length < THREAD_OUTLINE_TEXT_LENGTH
    ? text
    : text.replace(/<([^<>]*)$/, (_, token: string) =>
        /^[@#!]/.test(token) ? "" : token.split("|")[0]!,
      );
}
