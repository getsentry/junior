import { sql, type SQL } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  text,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { InboxItemNoticeRequest, InboxItemRequest } from "@/inbox/request";
import type { UserInputAnswer } from "@/inbox/user-input-request";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export function questionSearchDocument(table: {
  body: AnyPgColumn;
  title: AnyPgColumn;
}): SQL {
  return sql`(setweight(to_tsvector('simple', ${table.title}), 'A') || setweight(to_tsvector('simple', ${table.body}), 'B'))`;
}

export function questionFuzzyTitle(table: { title: AnyPgColumn }): SQL {
  return sql`lower(${table.title})`;
}

export const juniorQuestions = pgTable(
  "junior_questions",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => juniorThreads.conversationId, {
        onDelete: "cascade",
      }),
    turnId: text("turn_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    request: jsonb("request").$type<
      InboxItemRequest | InboxItemNoticeRequest
    >(),
    answer: jsonb("answer").$type<UserInputAnswer>(),
    answeredByUserId: text("answered_by_user_id").references(
      () => juniorUsers.id,
      { onDelete: "set null" },
    ),
    answeredAt: timestamptz("answered_at"),
    closedAt: timestamptz("closed_at"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    index("junior_questions_conversation_idx").on(table.conversationId),
    index("junior_questions_search_idx").using(
      "gin",
      questionSearchDocument(table),
    ),
    index("junior_questions_title_trgm_idx").using(
      "gin",
      sql`${questionFuzzyTitle(table)} gin_trgm_ops`,
    ),
  ],
);
