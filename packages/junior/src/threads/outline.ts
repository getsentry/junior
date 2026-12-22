import type { User } from "@sentry/junior-plugin-api";
import { and, asc, eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { juniorThreadEvents } from "@/db/schema";
import { outlineMessagePredicate } from "@/db/schema/thread-events";
import { resolveMentions } from "@/api/mentions";
import {
  THREAD_OUTLINE_TEXT_LENGTH,
  type ThreadOutline,
} from "./schema/outline";
import { readThreadAccessFromSql } from "./access";
import { reportParentAgentInput } from "./events";

const payload = juniorThreadEvents.payload;
const outlineText = sql<string>`coalesce(left(${payload}->>'text', ${THREAD_OUTLINE_TEXT_LENGTH}), '')`;

const legacyAgentInvocationIdSql = sql<
  string | null
>`${payload}->'meta'->>'agentInvocationId'`;

export async function readThreadOutline(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  threadId: string,
  options: { viewer?: User } = {},
): Promise<ThreadOutline | undefined> {
  const db = app.sql.db();
  const access = (
    await readThreadAccessFromSql(db, [threadId], options.viewer)
  ).get(threadId);
  if (!access) return undefined;
  if (!access.canViewPrivateContent) return { items: [] };

  const [rows, replies] = await Promise.all([
    db
      .select({
        agentInvocationId: legacyAgentInvocationIdSql,
        authorIdentityId: sql<
          string | null
        >`coalesce(${payload}->>'authorIdentityId', ${juniorThreadEvents.actorIdentityId})`,
        authorUserId: sql<
          string | null
        >`${payload}->'meta'->'author'->>'userId'`,
        createdAt: juniorThreadEvents.createdAt,
        seq: juniorThreadEvents.seq,
        text: outlineText,
      })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          outlineMessagePredicate(juniorThreadEvents),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq)),
    db
      .select({ seq: juniorThreadEvents.seq, text: outlineText })
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.threadId, threadId),
          sql`${juniorThreadEvents.type} = 'message'`,
          sql`${payload}->>'role' = 'assistant'`,
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq)),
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

  const tenantId = (await loadThreadSlackTenantIds(app.sql, [threadId])).get(
    threadId,
  );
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

function withoutCutToken(text: string): string {
  return text.length < THREAD_OUTLINE_TEXT_LENGTH
    ? text
    : text.replace(/<([^<>]*)$/, (_, token: string) =>
        /^[@#!]/.test(token) ? "" : token.split("|")[0]!,
      );
}
