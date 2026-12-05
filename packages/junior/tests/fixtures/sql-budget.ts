import { AsyncLocalStorage } from "node:async_hooks";
import diagnosticsChannel from "node:diagnostics_channel";
import { expect } from "vitest";

/** The SQL work of one measured call. */
export type SqlBudget = {
  /** Statements that the call sent, `BEGIN` and `COMMIT` included. */
  statements: number;
  /**
   * The longest chain of statements where each one starts after the one
   * before it ends. Statements that run at the same time share a round.
   * Inside a transaction that the call opened, a statement waits for the
   * one before it on the same client, even when both were sent at once.
   */
  serialRounds: number;
};

/** What `measureSql` saw, beside the budget. */
type SqlMeasurement = SqlBudget & {
  /**
   * Checkouts that found every pool client busy, so the statement waited for
   * another one to end. A budget does not hold it: it depends on the pool
   * size, which differs per driver, and on other work that holds clients.
   */
  poolWaits: number;
};

/** One SQL statement that a measured call sent, with its bind parameters. */
type SqlStatement = { text: string; params: readonly unknown[] };

// `after` is the statement before it in the same transaction, which it waits
// for.
type Span = { start: number; end?: number; after?: Span };

/** The pool fields that tell whether a checkout waits for a client. */
type PoolState = {
  idleCount: number;
  options: { max: number };
  totalCount: number;
  waitingCount: number;
};

// Channels that `pg-tracing-hook.ts` injects, the same ones that Sentry's
// Postgres integration reads to make database spans.
/**
 * The context of one traced `pg` call. The channel passes the same object to
 * every event of that call.
 */
type PgCall = { arguments?: unknown; self?: unknown };

const QUERY_CHANNEL = diagnosticsChannel.tracingChannel<PgCall, PgCall>(
  "orchestrion:pg:query",
);
const POOL_CONNECT_CHANNEL = diagnosticsChannel.tracingChannel<PgCall, PgCall>(
  "orchestrion:pg-pool:connect",
);

const ignore = () => {};

// The store holds each measurement that the current work runs in, so a
// statement of other work, such as a background task that an earlier test
// left running, does not count. Measurements can nest.
const measuredCalls = new AsyncLocalStorage<ReadonlySet<object>>();

// `pg` takes `query(text, values)` or `query({ text, values }, values)`.
function statementOf(args: unknown): SqlStatement | undefined {
  const [first, second] = Array.from(args as ArrayLike<unknown>);
  const config = typeof first === "string" ? { text: first } : first;
  if (!config || typeof config !== "object" || !("text" in config)) return;
  const values = "values" in config ? config.values : undefined;
  const params = Array.isArray(second) ? second : values;
  return {
    text: String(config.text),
    params: Array.isArray(params) ? params : [],
  };
}

function serialRounds(spans: readonly Span[]): number {
  const rounds = new Map<Span, number>();
  for (const [index, span] of spans.entries()) {
    let before = span.after ? (rounds.get(span.after) ?? 0) : 0;
    for (const other of spans.slice(0, index)) {
      if (other.end !== undefined && other.end < span.start) {
        before = Math.max(before, rounds.get(other)!);
      }
    }
    rounds.set(span, before + 1);
  }
  return Math.max(0, ...rounds.values());
}

// Return how many transactions and savepoints stay open after `text`.
function openAfter(open: number, text: string): number {
  const command = text.trimStart().toLowerCase();
  if (command.startsWith("begin") || command.startsWith("savepoint")) {
    return open + 1;
  }
  if (command.startsWith("release")) return Math.max(0, open - 1);
  if (command.startsWith("rollback to")) return open;
  if (command.startsWith("commit") || command.startsWith("rollback")) return 0;
  return open;
}

// pg-pool hands idle clients to waiting checkouts in order, so a checkout
// waits for a release when the pool is full and no idle client is left for
// it.
function waitsForClient(pool: unknown): boolean {
  const state = pool as PoolState;
  return (
    state.totalCount >= state.options.max &&
    state.idleCount <= state.waitingCount
  );
}

/**
 * Run `call` and count the SQL statements that it sends through `pg`, and how
 * many of them wait on each other. Also returns the statements in start order.
 * With `apart`, the statements count only here, not in a measurement that
 * runs around it, so work that runs beside the rest gets its own budget.
 */
export async function measureSql<T>(
  call: () => T | Promise<T>,
  options: { apart?: boolean } = {},
): Promise<{ result: T; sql: SqlMeasurement; statements: SqlStatement[] }> {
  // Event order, not time, decides whether one statement waits on another.
  let order = 0;
  const owner = {};
  const owned = () => measuredCalls.getStore()?.has(owner) === true;
  const spans = new Map<PgCall, Span>();
  const statements: SqlStatement[] = [];
  const connectStarts = new WeakMap<PgCall, number>();
  // The last statement sent on each client, and how many transactions and
  // savepoints the call holds open on it. A transaction runs on one client,
  // which sends one statement at a time.
  const lastOnClient = new WeakMap<object, Span>();
  const openTransactions = new WeakMap<object, number>();
  let poolWaits = 0;
  // A `pool.query` statement runs its query in the checkout callback. It
  // starts when `pool.query` is called, not when a client is free, so the
  // measured order does not depend on the pool size.
  const checkouts: PgCall[] = [];
  const connect = {
    start: (context: PgCall) => {
      if (!owned()) return;
      connectStarts.set(context, ++order);
      if (waitsForClient(context.self)) poolWaits++;
    },
    end: ignore,
    // pg-pool can call a waiting checkout back from another caller's
    // release, so a checkout is known by its start, not by the store. A
    // checkout that the call did not start stays on the stack too, so its
    // statements do not count when this call's release runs it.
    asyncStart: (context: PgCall) => {
      checkouts.push(context);
    },
    asyncEnd: (context: PgCall) => {
      if (checkouts.at(-1) === context) checkouts.pop();
    },
    error: ignore,
  };
  const finish = (context: PgCall) => {
    const span = spans.get(context);
    if (span) span.end = ++order;
  };
  const query = {
    start: (context: PgCall) => {
      const checkout = checkouts.at(-1);
      if (checkout ? !connectStarts.has(checkout) : !owned()) return;
      const start = checkout && connectStarts.get(checkout);
      const span: Span = { start: start ?? ++order };
      const statement = statementOf(context.arguments);
      const client = context.self;
      if (client && typeof client === "object") {
        const open = openTransactions.get(client) ?? 0;
        const busy = lastOnClient.get(client);
        if (open > 0 && busy && busy.end === undefined) span.after = busy;
        lastOnClient.set(client, span);
        openTransactions.set(client, openAfter(open, statement?.text ?? ""));
      }
      spans.set(context, span);
      if (statement) statements.push(statement);
    },
    end: ignore,
    asyncStart: ignore,
    asyncEnd: finish,
    error: finish,
  };
  POOL_CONNECT_CHANNEL.subscribe(connect);
  QUERY_CHANNEL.subscribe(query);
  try {
    // Await inside the store: a Drizzle query builder sends its SQL only
    // when it is awaited.
    const owners = options.apart
      ? new Set([owner])
      : new Set(measuredCalls.getStore()).add(owner);
    const result = await measuredCalls.run(owners, async () => await call());
    const all = [...spans.values()];
    return {
      result,
      sql: {
        poolWaits,
        serialRounds: serialRounds(all),
        statements: all.length,
      },
      statements,
    };
  } finally {
    QUERY_CHANNEL.unsubscribe(query);
    POOL_CONNECT_CHANNEL.unsubscribe(connect);
  }
}

/**
 * Assert that `call` stays within a SQL budget. Set the budget to the
 * measured value. Lower it when a change sends fewer statements. Do not
 * raise it to pass.
 */
export async function expectSqlBudget<T>(
  call: () => T | Promise<T>,
  budget: SqlBudget,
): Promise<T> {
  const { result, sql } = await measureSql(call);
  expectWithinSqlBudget(sql, budget);
  return result;
}

/** Assert that a `measureSql` result stays within a SQL budget. */
export function expectWithinSqlBudget(sql: SqlBudget, budget: SqlBudget) {
  expect(sql.statements, "no SQL statement was measured").toBeGreaterThan(0);
  expect(sql.statements).toBeLessThanOrEqual(budget.statements);
  expect(sql.serialRounds).toBeLessThanOrEqual(budget.serialRounds);
}
