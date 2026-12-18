import {
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { juniorThreadEvents } from "./thread-events";
import { juniorThreads } from "./threads";

export const juniorLeadRequests = pgTable(
  "junior_lead_requests",
  {
    leadId: text("lead_id").notNull(),
    messageSeq: integer("message_seq").notNull(),
    openedByTurn: text("opened_by_turn").notNull(),
    status: text("status", { enum: ["open", "done", "failed", "stopped"] })
      .notNull()
      .default("open"),
    closedByTurn: text("closed_by_turn"),
  },
  (table) => [
    primaryKey({ columns: [table.leadId, table.messageSeq] }),
    foreignKey({
      name: "junior_lead_requests_message_fk",
      columns: [table.leadId, table.messageSeq],
      foreignColumns: [juniorThreadEvents.threadId, juniorThreadEvents.seq],
    }).onDelete("cascade"),
    index("junior_lead_requests_status_idx").on(
      table.leadId,
      table.status,
      table.messageSeq,
    ),
    index("junior_lead_requests_open_idx")
      .on(table.leadId)
      .where(sql`${table.status} = 'open'`),
  ],
);

export const juniorLeadWork = pgTable(
  "junior_lead_work",
  {
    leadId: text("lead_id").notNull(),
    messageSeq: integer("message_seq").notNull(),
    childId: text("child_id")
      .notNull()
      .references(() => juniorThreads.threadId, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.leadId, table.messageSeq, table.childId] }),
    foreignKey({
      name: "junior_lead_work_request_fk",
      columns: [table.leadId, table.messageSeq],
      foreignColumns: [
        juniorLeadRequests.leadId,
        juniorLeadRequests.messageSeq,
      ],
    }).onDelete("cascade"),
    index("junior_lead_work_child_idx").on(table.childId),
  ],
);
