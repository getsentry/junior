import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { measureSql } from "../fixtures/sql-budget";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("SQL budget measurement", () => {
  it("counts statements that start together as one round", async () => {
    const executor = testApp().sql;
    // More reads than the pool has connections still share one round. The
    // reads past the pool size wait for a connection.
    const { sql: budget } = await measureSql(() =>
      Promise.all(
        Array.from({ length: 5 }, () =>
          testApp()
            .sql.db()
            .execute(sql`select 1`),
        ),
      ),
    );
    expect(budget).toEqual({ poolWaits: 2, statements: 5, serialRounds: 1 });

    const { sql: serial } = await measureSql(async () => {
      await executor.query("select 1");
      await testApp()
        .sql.db()
        .execute(sql`select 2`);
    });
    expect(serial).toEqual({ poolWaits: 0, statements: 2, serialRounds: 2 });
  });

  it("counts each statement of a transaction", async () => {
    const executor = testApp().sql;
    const { sql: budget } = await measureSql(() =>
      executor.transaction(() => executor.query("select 1")),
    );
    expect(budget).toEqual({ poolWaits: 0, statements: 3, serialRounds: 3 });

    // A transaction's client sends one statement at a time.
    const { sql: together } = await measureSql(() =>
      executor.transaction(() =>
        Promise.all([executor.query("select 1"), executor.query("select 2")]),
      ),
    );
    expect(together).toEqual({ poolWaits: 0, statements: 4, serialRounds: 4 });
  });

  it("leaves statements measured apart out of the measurement around them", async () => {
    const executor = testApp().sql;
    let apart: unknown;
    const { sql: around } = await measureSql(async () => {
      await executor.query("select 1");
      apart = (
        await measureSql(() => executor.query("select 2"), { apart: true })
      ).sql;
      await executor.query("select 3");
    });
    expect(around).toEqual({ poolWaits: 0, statements: 2, serialRounds: 2 });
    expect(apart).toEqual({ poolWaits: 0, statements: 1, serialRounds: 1 });
  });
});
