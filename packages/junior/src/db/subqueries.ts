import { QueryBuilder } from "drizzle-orm/pg-core";

/**
 * Builds subqueries only. The statement that holds them runs on the app's
 * database.
 */
export const subqueries = new QueryBuilder();
