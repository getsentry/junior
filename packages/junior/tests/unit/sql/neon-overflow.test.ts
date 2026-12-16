import { Client } from "@neondatabase/serverless";
import { sql } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNeonJuniorSqlExecutor } from "@/db/neon";
import { juniorThreads } from "@/db/schema";
import { ErrorEvent } from "undici";
import { useLogRecords } from "../../fixtures/logging";
import { mswServer } from "../../msw/server";

const CONNECTION_STRING =
  "postgresql://junior:secret@ep-overflow-test.test.aws.neon.tech/neondb";

const records = useLogRecords();

function logged(level: string) {
  return records.filter((record) => record.level === level);
}

const wire = {
  clientsOpened: 0,
  clientsReady: 0,
  clientsClosed: 0,
  clients: [] as FakeClient[],
  failNextConnect: false,
  connectError: undefined as unknown,
  failSet: false,
  websocketQueries: [] as string[],
  httpQueries: [] as string[],
};

class FakeClient extends Client {}
Object.assign(FakeClient.prototype, {
  connect(this: FakeClient, callback: (error?: unknown) => void) {
    wire.clientsOpened++;
    wire.clients.push(this);
    const failed = wire.failNextConnect;
    wire.failNextConnect = false;
    setImmediate(() => {
      if (failed) {
        callback(wire.connectError ?? new Error("connection refused"));
        return;
      }
      wire.clientsReady++;
      callback();
    });
  },
  async query(input: string | { text: string; rowMode?: string }) {
    const config = typeof input === "string" ? { text: input } : input;
    wire.websocketQueries.push(config.text);
    await new Promise((resolve) => setImmediate(resolve));
    if (wire.failSet && config.text.startsWith("SET ")) {
      throw new Error("permission denied to set parameter");
    }
    if (config.text.includes("pg_try_advisory_lock")) {
      return { command: "SELECT", rowCount: 1, rows: [{ locked: true }] };
    }
    return {
      command: "SELECT",
      rowCount: 1,
      fields: [{ name: "transport", dataTypeID: 25 }],
      rows:
        config.rowMode === "array"
          ? [["websocket"]]
          : [{ transport: "websocket" }],
    };
  },
  end(callback?: () => void) {
    wire.clientsClosed++;
    callback?.();
  },
});

function createExecutor() {
  return createNeonJuniorSqlExecutor({
    connectionString: CONNECTION_STRING,
    Client: FakeClient,
    statementTimeoutMs: 30_000,
  });
}

const POOL_IDLE_TIMEOUT_MS = 300_000;

describe("Neon pool overflow", () => {
  let executor: ReturnType<typeof createNeonJuniorSqlExecutor>;

  beforeEach(() => {
    wire.clientsOpened = 0;
    wire.clientsReady = 0;
    wire.clientsClosed = 0;
    wire.clients.length = 0;
    wire.failNextConnect = false;
    wire.connectError = undefined;
    wire.failSet = false;
    wire.websocketQueries.length = 0;
    wire.httpQueries.length = 0;
    mswServer.use(
      http.post("https://api.test.aws.neon.tech/sql", async ({ request }) => {
        const body = (await request.json()) as { query: string };
        wire.httpQueries.push(body.query);
        return HttpResponse.json({
          command: "SELECT",
          rowCount: 1,
          fields: [{ name: "transport", dataTypeID: 25 }],
          rows: [["http"]],
          rowAsArray: true,
        });
      }),
    );
    executor = createExecutor();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await executor.close();
  });

  it("sends a burst wider than the idle clients over HTTP, then grows the pool", async () => {
    await executor.query("select 'warm'");
    expect(wire.clientsOpened).toBe(1);

    const burst = () =>
      Promise.all([
        executor.query<{ transport: string }>("select $1::text", ["a"]),
        executor.query<{ transport: string }>("select $1::text", ["b"]),
        executor
          .db()
          .select({ transport: juniorThreads.threadId })
          .from(juniorThreads),
      ]);
    const results = await burst();

    expect(results.map((rows) => rows[0]?.transport)).toEqual([
      "websocket",
      "http",
      "http",
    ]);
    expect(wire.httpQueries).toEqual([
      "select $1::text",
      'select "thread_id" from "junior_threads"',
    ]);

    await vi.waitFor(() => expect(wire.clientsReady).toBe(3));
    expect((await burst()).map((rows) => rows[0]?.transport)).toEqual([
      "websocket",
      "websocket",
      "websocket",
    ]);
    expect(wire.clientsOpened).toBe(3);
    expect(wire.httpQueries).toHaveLength(2);
  });

  it("never grows the pool past max", async () => {
    await executor.query("select 'warm'");
    const burst = () =>
      Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          executor.query<{ transport: string }>("select $1::int", [index]),
        ),
      );

    await burst();
    await vi.waitFor(() => expect(wire.clientsReady).toBe(10));
    const transports = (await burst()).map((rows) => rows[0]?.transport);

    expect(
      transports.filter((transport) => transport === "websocket"),
    ).toHaveLength(10);
    expect(wire.clientsOpened).toBe(10);
  });

  it("keeps a failed background connect from failing queries", async () => {
    await executor.query("select 'warm'");
    wire.failNextConnect = true;
    wire.connectError = new ErrorEvent("error", {
      message: "",
      error: new TypeError(""),
    });

    const [first, second] = await Promise.all([
      executor.query<{ transport: string }>("select 1"),
      executor.query<{ transport: string }>("select 2"),
    ]);
    expect([first[0]?.transport, second[0]?.transport]).toEqual([
      "websocket",
      "http",
    ]);
    await vi.waitFor(() => expect(wire.clientsOpened).toBe(2));
    await vi.waitFor(() =>
      expect(logged("warn")).toEqual([
        expect.objectContaining({
          eventName: "db.pool.client.connect_failed",
          attributes: expect.objectContaining({
            "app.db.driver": "neon",
            "error.type": "Error",
            "exception.message":
              "WebSocket connect failed: TypeError (no message)",
          }),
        }),
      ]),
    );
    expect(logged("error")).toEqual([]);

    await Promise.all([executor.query("select 3"), executor.query("select 4")]);
    await vi.waitFor(() => expect(wire.clientsReady).toBe(2));
    expect(wire.clientsOpened).toBe(3);
  });

  it("reports a failed idle client as a readable warning", async () => {
    await executor.query("select 'warm'");
    const cause = new Error("Connection terminated unexpectedly");
    wire.clients[0]?.emit(
      "error",
      new ErrorEvent("error", { message: "", error: cause }),
    );

    expect(logged("warn")).toEqual([
      expect.objectContaining({
        eventName: "db.pool.client.failed",
        attributes: expect.objectContaining({
          "app.db.driver": "neon",
          "error.type": "Error",
          "exception.message": `WebSocket idle client failed: ${cause.message}`,
        }),
      }),
    ]);
    expect(logged("error")).toEqual([]);
    await executor.query("select 1");
    expect(wire.clientsOpened).toBe(2);
  });

  it("opens one client again after every client idles out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await executor.query("select 'warm'");
    await Promise.all([executor.query("select 1"), executor.query("select 2")]);
    await vi.waitFor(() => expect(wire.clientsReady).toBe(2));

    const oneMinuteMs = 60_000;
    vi.advanceTimersByTime(oneMinuteMs);
    expect(wire.clientsClosed).toBe(0);
    vi.advanceTimersByTime(POOL_IDLE_TIMEOUT_MS - oneMinuteMs);

    expect(wire.clientsClosed).toBe(2);
    await vi.waitFor(() => expect(wire.clientsReady).toBe(3));

    vi.advanceTimersByTime(POOL_IDLE_TIMEOUT_MS);
    await new Promise((resolve) => setImmediate(resolve));
    expect(wire.clientsClosed).toBe(2);
    const [row] = await executor.query<{ transport: string }>("select 3");
    expect(row?.transport).toBe("websocket");
    expect(wire.clientsOpened).toBe(3);

    const closing = executor;
    executor = createExecutor();
    await closing.close();
    await new Promise((resolve) => setImmediate(resolve));
    expect(wire.clientsClosed).toBe(3);
    expect(wire.clientsOpened).toBe(3);
  });

  it("tries one reconnect when it fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await executor.query("select 'warm'");
    await Promise.all([executor.query("select 1"), executor.query("select 2")]);
    await vi.waitFor(() => expect(wire.clientsReady).toBe(2));
    wire.failNextConnect = true;

    vi.advanceTimersByTime(POOL_IDLE_TIMEOUT_MS);

    await vi.waitFor(() => expect(wire.clientsOpened).toBe(3));
    await new Promise((resolve) => setImmediate(resolve));
    expect(wire.clientsOpened).toBe(3);
    const [row] = await executor.query<{ transport: string }>("select 3");
    expect(row?.transport).toBe("websocket");
    expect(wire.clientsOpened).toBe(4);
  });

  it("uses a free client while pg-pool hands another one over", async () => {
    await executor.withMigrationLock("junior_migrations", async () => {
      await Promise.all([
        executor.execute("select 'warm 1'"),
        executor.execute("select 'warm 2'"),
      ]);
    });
    wire.websocketQueries.length = 0;

    const first = executor.query("select 'first'");
    const second = new Promise((resolve) => {
      process.nextTick(() => resolve(executor.query("select 'second'")));
    });
    await Promise.all([first, second]);

    expect(wire.websocketQueries).toEqual([
      "select 'first'",
      "select 'second'",
    ]);
    expect(wire.httpQueries).toEqual([]);
  });

  it("keeps every query in a transaction on its client", async () => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const transaction = executor.transaction(async () => {
      await finished;
      return await Promise.all([
        executor.query<{ transport: string }>("select 1"),
        executor.query<{ transport: string }>("select 2"),
        executor.query<{ transport: string }>("select 3"),
      ]);
    });
    await vi.waitFor(() => expect(wire.websocketQueries).toContain("BEGIN"));

    await executor.db().execute(sql`select 'outside'`);
    finish();

    expect((await transaction).flat()).toEqual([
      { transport: "websocket" },
      { transport: "websocket" },
      { transport: "websocket" },
    ]);
    expect(wire.websocketQueries).toEqual([
      "BEGIN",
      "select 1",
      "select 2",
      "select 3",
      "COMMIT",
    ]);
    expect(wire.httpQueries).toEqual(["select 'outside'"]);
  });

  it("keeps migration queries on WebSocket while the lock holds a client", async () => {
    await executor.withMigrationLock("junior_migrations", async () => {
      await executor.execute("CREATE INDEX CONCURRENTLY example ON t (c)");
    });

    expect(wire.clientsOpened).toBe(2);
    expect(wire.websocketQueries).toEqual([
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      "CREATE INDEX CONCURRENTLY example ON t (c)",
    ]);
    expect(wire.httpQueries).toEqual([]);
  });

  it("sends every migration session query over WebSocket with the statement timeout off", async () => {
    const migration = createNeonJuniorSqlExecutor({
      connectionString: CONNECTION_STRING,
      Client: FakeClient,
      migrationSession: true,
    });
    try {
      await migration.query("select 'warm'");
      await Promise.all([
        migration.query("select 'a'"),
        migration.query("select 'b'"),
      ]);

      expect(wire.clientsOpened).toBe(2);
      expect(wire.httpQueries).toEqual([]);
      expect(
        wire.websocketQueries.filter(
          (query) => query === "SET statement_timeout = 0",
        ),
      ).toHaveLength(wire.clientsOpened);

      wire.failSet = true;
      const results = await Promise.allSettled([
        migration.query("select 'c'"),
        migration.query("select 'd'"),
        migration.query("select 'e'"),
      ]);

      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
        "rejected",
      ]);
      expect(results[2]).toMatchObject({
        reason: { message: "permission denied to set parameter" },
      });
      expect(wire.clientsOpened).toBe(3);
      expect(wire.clientsOpened - wire.clientsClosed).toBe(2);
    } finally {
      await migration.close();
    }
  });
});
