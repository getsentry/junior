import { AsyncLocalStorage } from "node:async_hooks";
import diagnosticsChannel from "node:diagnostics_channel";
import { expect } from "vitest";

export type SqlBudget = {
  statements: number;
  serialRounds: number;
};

type SqlStatement = { text: string; params: readonly unknown[] };

type Span = { start: number; end?: number };

type PgCall = { arguments?: unknown };

const QUERY_CHANNEL = diagnosticsChannel.tracingChannel<PgCall, PgCall>(
  "orchestrion:pg:query",
);
const POOL_CONNECT_CHANNEL = diagnosticsChannel.tracingChannel<PgCall, PgCall>(
  "orchestrion:pg-pool:connect",
);

const ignore = () => {};

const measuredCalls = new AsyncLocalStorage<ReadonlySet<object>>();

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
  const rounds: number[] = [];
  for (const [index, span] of spans.entries()) {
    let before = 0;
    for (const [previous, other] of spans.slice(0, index).entries()) {
      if (other.end !== undefined && other.end < span.start) {
        before = Math.max(before, rounds[previous]!);
      }
    }
    rounds.push(before + 1);
  }
  return Math.max(0, ...rounds);
}

export async function measureSql<T>(
  call: () => T | Promise<T>,
): Promise<{ result: T; sql: SqlBudget; statements: SqlStatement[] }> {
  let order = 0;
  const owner = {};
  const owned = () => measuredCalls.getStore()?.has(owner) === true;
  const spans = new Map<PgCall, Span>();
  const statements: SqlStatement[] = [];
  const connectStarts = new WeakMap<PgCall, number>();
  const checkouts: PgCall[] = [];
  const connect = {
    start: (context: PgCall) => {
      if (owned()) connectStarts.set(context, ++order);
    },
    end: ignore,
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
      spans.set(context, { start: start ?? ++order });
      const statement = statementOf(context.arguments);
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
    const owners = new Set(measuredCalls.getStore()).add(owner);
    const result = await measuredCalls.run(owners, async () => await call());
    const all = [...spans.values()];
    return {
      result,
      sql: { statements: all.length, serialRounds: serialRounds(all) },
      statements,
    };
  } finally {
    QUERY_CHANNEL.unsubscribe(query);
    POOL_CONNECT_CHANNEL.unsubscribe(connect);
  }
}

export async function expectSqlBudget<T>(
  call: () => T | Promise<T>,
  budget: SqlBudget,
): Promise<T> {
  const { result, sql } = await measureSql(call);
  expect(sql.statements, "no SQL statement was measured").toBeGreaterThan(0);
  expect(sql.statements).toBeLessThanOrEqual(budget.statements);
  expect(sql.serialRounds).toBeLessThanOrEqual(budget.serialRounds);
  return result;
}
