import type { TicketState } from "@sentry/junior-plugin-api";
import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { timestamptz } from "./timestamps";

/**
 * Latest known state for one Ticket that an Annotation names, such as a
 * GitHub issue. The cards of its Annotations read it by subject.
 */
export const juniorTickets = pgTable(
  "junior_tickets",
  {
    id: uuid("id").primaryKey(),
    closedAt: timestamptz("closed_at"),
    /** Set once the provider deletes the Ticket. A later update is ignored. */
    deletedAt: timestamptz("deleted_at"),
    openedAt: timestamptz("opened_at").notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    state: text("state").$type<TicketState>().notNull(),
    title: text("title"),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_tickets_provider_id_idx").on(
      table.provider,
      table.providerId,
    ),
  ],
);
