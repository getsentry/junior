import { AsyncLocalStorage } from "node:async_hooks";
import {
  neon,
  Pool,
  type Client,
  type CustomTypesConfig,
  type PoolClient,
  type PoolConfig,
  type QueryResultRow,
} from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { MigrationConfig } from "drizzle-orm/migrator";
import { Agent } from "undici";
import type { JuniorDatabase, JuniorSqlExecutor } from "./db";
import { forwardInfoMessages } from "./info-messages";
import { turnOffStatementTimeout } from "./statement-timeout";
import { applyMigrations, waitForMigrationLock } from "./migrate";
import { logWarn } from "@/chat/logging";
import * as Sentry from "@/chat/sentry";

type QueryClient = Pool | PoolClient | Client;

type PlainQuery = {
  text: string;
  values?: unknown[];
  rowMode?: string;
  types?: CustomTypesConfig;
};

const POOL_MAX = 10;

function toWebSocketError(error: unknown, failure: string): Error {
  if (error instanceof Error) {
    return error;
  }
  const event = (error ?? {}) as {
    type?: unknown;
    message?: unknown;
    error?: unknown;
  };
  const cause = event.error instanceof Error ? event.error : undefined;
  const reason =
    (typeof event.message === "string" && event.message) ||
    cause?.message ||
    (cause && `${cause.name} (no message)`) ||
    (typeof event.type === "string" && event.type) ||
    String(error);
  return new Error(
    `WebSocket ${failure}: ${reason}`,
    event.error === undefined ? undefined : { cause: event.error },
  );
}

function warnWebSocketFailure(
  name: "db.pool.client.connect_failed" | "db.pool.client.failed",
  error: unknown,
  failure: string,
) {
  const reported = toWebSocketError(error, failure);
  logWarn(name, {
    "app.db.driver": "neon",
    "error.type": reported.name,
    "exception.message": reported.message,
  });
}

class OverflowPool extends Pool {
  private pendingAcquires = 0;
  private readonly webSocketOnly = new AsyncLocalStorage<true>();
  private readonly sql;
  private readonly dispatcher: Agent;
  private readonly statementTimeoutMs: number | false | undefined;
  private readonly migrationSession: boolean;

  constructor(args: {
    connectionString: string;
    migrationSession?: boolean;
    statementTimeoutMs?: number | false;
    dispatcher: Agent;
    Client: typeof Client;
  }) {
    const config: PoolConfig & { verify?: typeof turnOffStatementTimeout } = {
      connectionString: args.connectionString,
      max: POOL_MAX,
      idleTimeoutMillis: 300_000,
      min: 1,
      statement_timeout: args.statementTimeoutMs,
      verify: args.migrationSession ? turnOffStatementTimeout : undefined,
    };
    super(config);
    this.Client = args.Client;
    this.sql = neon(args.connectionString, { fullResults: true });
    this.dispatcher = args.dispatcher;
    this.statementTimeoutMs = args.statementTimeoutMs;
    this.migrationSession = args.migrationSession === true;
    this.on("remove", () => this.reconnectWhenEmpty());
  }

  /* oxlint-disable typescript/no-explicit-any, typescript/no-unsafe-argument, typescript/no-unsafe-assignment -- pg overloads need loose parameters. */
  override query(input: any, values?: any, callback?: any): any {
    const query: PlainQuery | undefined =
      typeof input === "string" ? { text: input } : input;
    if (
      callback !== undefined ||
      typeof values === "function" ||
      typeof query?.text !== "string" ||
      "submit" in query
    ) {
      return super.query(input, values, callback);
    }
    const params: unknown[] = values ?? query.values ?? [];
    /* oxlint-enable typescript/no-explicit-any, typescript/no-unsafe-argument, typescript/no-unsafe-assignment */
    if (
      this.migrationSession ||
      this.webSocketOnly.getStore() ||
      this.idleCount > this.pendingAcquires ||
      this.totalCount === 0
    ) {
      return this.queryWebSocket(query, params);
    }
    this.growInBackground();
    return this.queryHttp(query, params);
  }

  private growInBackground() {
    setImmediate(() => {
      if (this.ending || this.idleCount > 0 || this.totalCount >= POOL_MAX) {
        return;
      }
      this.openClient();
    });
  }

  private reconnectWhenEmpty() {
    setImmediate(() => {
      if (this.ending || this.totalCount > 0) {
        return;
      }
      this.openClient();
    });
  }

  private openClient() {
    this.connect((error, client) => {
      if (client) {
        client.release();
        return;
      }
      warnWebSocketFailure(
        "db.pool.client.connect_failed",
        error,
        "connect failed",
      );
    });
  }

  async onWebSocket<T>(callback: () => Promise<T>): Promise<T> {
    return await this.webSocketOnly.run(true, callback);
  }

  private async queryWebSocket(query: PlainQuery, params: unknown[]) {
    const client = await this.acquire();
    try {
      const result = await client.query({ ...query, values: params });
      client.release();
      return result;
    } catch (error) {
      client.release(error as Error);
      throw error;
    }
  }

  private acquire(): Promise<PoolClient> {
    this.pendingAcquires++;
    return new Promise((resolve, reject) => {
      this.connect((error, client) => {
        this.pendingAcquires--;
        if (client) {
          resolve(client);
        } else {
          reject(error ?? new Error("pg pool returned no client"));
        }
      });
    });
  }

  private async queryHttp(query: PlainQuery, params: unknown[]) {
    const fetchOptions: { dispatcher: Agent; signal?: AbortSignal } = {
      dispatcher: this.dispatcher,
    };
    if (this.statementTimeoutMs) {
      fetchOptions.signal = AbortSignal.timeout(this.statementTimeoutMs);
    }
    return await Sentry.withScope(async (scope) => {
      scope.setAttributes({ "app.db.transport": "http" });
      return await this.sql.query(query.text, params, {
        arrayMode: query.rowMode === "array",
        fullResults: true,
        types: query.types ?? this.options.types,
        fetchOptions,
      });
    });
  }
}

export type NeonJuniorSqlExecutor = JuniorSqlExecutor;

class NeonExecutor implements NeonJuniorSqlExecutor {
  private readonly transactionClient = new AsyncLocalStorage<PoolClient>();
  private savepointId = 0;
  private isolatedQueryId = 0;

  private readonly pool: OverflowPool;
  private readonly dispatcher: Agent;

  constructor(pool: OverflowPool, dispatcher: Agent) {
    this.pool = pool;
    this.dispatcher = dispatcher;
  }

  db(): JuniorDatabase {
    return drizzle({ client: this.queryClient() }) as JuniorDatabase;
  }

  async execute(
    statement: string,
    params: readonly unknown[] = [],
  ): Promise<void> {
    await this.queryClient().query(statement, [...params]);
  }

  async query<T = unknown>(
    statement: string,
    params: readonly unknown[] = [],
  ): Promise<T[]> {
    const result = await this.queryClient().query<QueryResultRow>(statement, [
      ...params,
    ]);
    return result.rows as T[];
  }

  async queryIsolated<T = unknown>(
    statement: string,
    params: readonly unknown[] = [],
  ): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<QueryResultRow>({
        name: `junior_isolated_${++this.isolatedQueryId}`,
        text: statement,
        values: [...params],
      });
      return result.rows as T[];
    } finally {
      client.release(true);
    }
  }

  async migrate(config: MigrationConfig): Promise<void> {
    await applyMigrations(this, config);
  }

  async transaction<T>(callback: () => Promise<T>): Promise<T> {
    const existingClient = this.transactionClient.getStore();
    if (existingClient) {
      const savepoint = `junior_savepoint_${++this.savepointId}`;
      await existingClient.query(`SAVEPOINT ${savepoint}`);
      try {
        const result = await callback();
        await existingClient.query(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        await existingClient.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await existingClient.query(`RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      }
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.transactionClient.run(client, callback);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async withLock<T>(lockName: string, callback: () => Promise<T>): Promise<T> {
    if (!lockName) {
      throw new Error("SQL lock name is required");
    }
    const existingClient = this.transactionClient.getStore();
    if (existingClient) {
      await existingClient.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        lockName,
      ]);
      return await callback();
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      return await this.transactionClient.run(client, async () => {
        try {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            lockName,
          ]);
          const result = await callback();
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      });
    } finally {
      client.release();
    }
  }

  async withMigrationLock<T>(
    migrationTable: string,
    callback: () => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    const lockName = `junior:migrate:${migrationTable}`;
    try {
      await waitForMigrationLock(async () => {
        const result = await client.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
          [lockName],
        );
        return result.rows[0]?.locked === true;
      });
      return await this.pool.onWebSocket(callback);
    } finally {
      client.release(true);
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
    await this.dispatcher.close();
  }

  private queryClient(): QueryClient {
    return this.transactionClient.getStore() ?? this.pool;
  }
}

export function createNeonJuniorSqlExecutor(args: {
  connectionString: string;
  Client: typeof Client;
  migrationSession?: boolean;
  onInfo?: ((message: string) => void) | undefined;
  statementTimeoutMs?: number | false;
}): NeonJuniorSqlExecutor {
  const { onInfo, ...poolArgs } = args;
  const dispatcher = new Agent({ allowH2: true });
  const pool = new OverflowPool({ ...poolArgs, dispatcher });
  pool.on("error", (error: unknown) => {
    warnWebSocketFailure("db.pool.client.failed", error, "idle client failed");
  });
  if (onInfo) {
    forwardInfoMessages(pool, onInfo);
  }
  return new NeonExecutor(pool, dispatcher);
}
