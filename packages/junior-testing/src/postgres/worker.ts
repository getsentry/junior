import { inject } from "vitest";
import {
  parsePostgresHarnessConfig,
  type PostgresHarnessConfig,
} from "./config";
import { getPostgresWorkerDatabaseUrl } from "./transaction";

declare module "vitest" {
  export interface ProvidedContext {
    postgresSkipMigrations?: string[];
    postgresTestHarness: PostgresHarnessConfig;
  }
}

export async function getPostgresTestDatabaseUrl(): Promise<string> {
  return await getPostgresWorkerDatabaseUrl(
    parsePostgresHarnessConfig(inject("postgresTestHarness")),
  );
}
