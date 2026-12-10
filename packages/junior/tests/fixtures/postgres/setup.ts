import diagnosticsChannel from "node:diagnostics_channel";
import { afterAll, afterEach, beforeEach, inject } from "vitest";
import {
  assertLocalPostgresUrl,
  getPostgresWorkerDatabaseUrl,
  parsePostgresHarnessConfig,
} from "@sentry/junior-testing/postgres";

declare module "vitest" {
  interface TaskMeta {
    /** The test opted into the worker database with `useDatabase()`. */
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

/** Point this worker at its database and count the statements sent to it. */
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
  // Sentry's `--import` hook injects this channel. Its `self` is the `pg`
  // client.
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

// Only tests that call `useDatabase()` empty the tables first. A test that
// sends SQL without it reads the rows that an earlier test left, so it fails.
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
