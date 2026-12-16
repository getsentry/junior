import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as z from "zod";

export type GitHubDb = PgAsyncDatabase<PgQueryResultHKT>;

export const gitHubDbSchema = z.custom<GitHubDb>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    "select" in value &&
    "update" in value,
  "Expected a Drizzle Postgres database",
);
