import { Client } from "@neondatabase/serverless";
import type { JuniorSqlExecutor } from "./db";
import { createNeonJuniorSqlExecutor } from "./neon";
import { createPostgresJuniorSqlExecutor } from "./postgres";
import type { JuniorConfig } from "@/config";
import { DEFAULT_SQL_STATEMENT_TIMEOUT_MS } from "@/config/sql";

export function createJuniorSqlExecutor(args: {
  connectionString: string;
  driver: JuniorConfig["sql"]["driver"];
  migrationSession?: boolean;
  onInfo?: (message: string) => void;
  statementTimeoutMs?: number | false;
}): JuniorSqlExecutor {
  const statementTimeoutMs = args.migrationSession
    ? false
    : (args.statementTimeoutMs ?? DEFAULT_SQL_STATEMENT_TIMEOUT_MS);
  if (args.driver === "postgres") {
    return createPostgresJuniorSqlExecutor({
      connectionString: args.connectionString,
      migrationSession: args.migrationSession,
      onInfo: args.onInfo,
      statementTimeoutMs,
    });
  }
  return createNeonJuniorSqlExecutor({
    connectionString: args.connectionString,
    Client,
    migrationSession: args.migrationSession,
    onInfo: args.onInfo,
    statementTimeoutMs,
  });
}
