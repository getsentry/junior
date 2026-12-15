import diagnosticsChannel from "node:diagnostics_channel";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import {
  assertLocalPostgresUrl,
  getPostgresWorkerDatabaseUrl,
  parsePostgresHarnessConfig,
} from "@sentry/junior-testing/postgres";

declare module "vitest" {
  interface TaskMeta {
    database?: boolean;
  }
}

const harnessConfig = inject("juniorPostgresHarness");
const originalDatabaseUrl = process.env["DATABASE_URL"];
const originalJuniorDatabaseDriver = process.env["JUNIOR_DATABASE_DRIVER"];
const QUERY_START_CHANNEL = "tracing:orchestrion:pg:query:start";

const statements = harnessConfig
  ? await connectWorkerDatabase(harnessConfig)
  : undefined;

async function connectWorkerDatabase(
  config: NonNullable<typeof harnessConfig>,
) {
  const databaseUrl = await getPostgresWorkerDatabaseUrl(
    parsePostgresHarnessConfig(config),
  );
  assertLocalPostgresUrl(databaseUrl);
  process.env["DATABASE_URL"] = databaseUrl;
  process.env["JUNIOR_DATABASE_DRIVER"] = "postgres";
  const workerDatabase = new URL(databaseUrl).pathname.slice(1);
  let count = 0;
  const onQueryStart = (message: unknown) => {
    const client = (message as { self?: { database?: unknown } }).self;
    if (client?.database === workerDatabase) count += 1;
  };
  diagnosticsChannel.subscribe(QUERY_START_CHANNEL, onQueryStart);
  return {
    read: () => count,
    reset: () => {
      count = 0;
    },
    stop: () =>
      diagnosticsChannel.unsubscribe(QUERY_START_CHANNEL, onQueryStart),
  };
}

beforeEach(() => {
  statements?.reset();
});

afterEach(({ task }) => {
  const sent = statements?.read();
  if (sent && !task.meta.database) {
    throw new Error(
      `This test sent ${sent} SQL statements to the test database without useDatabase(). Call useDatabase() from tests/fixtures/sql at file or describe scope.`,
    );
  }
});

afterAll(() => {
  statements?.stop();
  if (originalDatabaseUrl === undefined) {
    delete process.env["DATABASE_URL"];
  } else {
    process.env["DATABASE_URL"] = originalDatabaseUrl;
  }
  if (originalJuniorDatabaseDriver === undefined) {
    delete process.env["JUNIOR_DATABASE_DRIVER"];
  } else {
    process.env["JUNIOR_DATABASE_DRIVER"] = originalJuniorDatabaseDriver;
  }
});
