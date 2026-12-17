import { index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";

export const juniorThreadBindings = pgTable(
  "junior_thread_bindings",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => juniorThreads.threadId),
    provider: text("provider").notNull(),
    providerTenantId: text("provider_tenant_id").notNull().default(""),
    /*
     * TODO(dcramer): Rename provider_destination_id with the Location SQL
     * migration. It identifies the provider place that contains the thread.
     */
    providerDestinationId: text("provider_destination_id").notNull(),
    providerThreadId: text("provider_thread_id").notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_thread_bindings_provider_thread_pk",
      columns: [
        table.provider,
        table.providerTenantId,
        table.providerDestinationId,
        table.providerThreadId,
      ],
    }),
    index("junior_thread_bindings_thread_idx").on(table.threadId),
  ],
);
