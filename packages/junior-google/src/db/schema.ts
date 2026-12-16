import { bigint, pgTable, text } from "drizzle-orm/pg-core";

export const juniorGoogleAccounts = pgTable("junior_google_accounts", {
  accountEmail: text("account_email").primaryKey(),
  refreshToken: text("refresh_token").notNull(),
  scope: text("scope").notNull(),
  connectedBy: text("connected_by").notNull(),
  connectedAtMs: bigint("connected_at_ms", { mode: "number" }).notNull(),
});
