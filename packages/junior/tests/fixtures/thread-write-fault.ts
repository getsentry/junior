import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

/**
 * Make the database refuse the first insert or update of a Thread row
 * that matches `condition`, an SQL test on the new row, until the test ends.
 */
export async function failFirstThreadWrite(
  sql: JuniorSqlExecutor,
  condition: string,
) {
  // A sequence keeps its count when the failed write rolls back.
  await sql.query(`create sequence fail_thread_write_count`);
  await sql.query(
    `create function fail_thread_write() returns trigger language plpgsql as $$ begin if nextval('fail_thread_write_count') = 1 then raise exception 'thread write failed'; end if; return new; end $$`,
  );
  await sql.query(
    `create trigger fail_thread_write before insert or update on junior_threads for each row when (${condition}) execute function fail_thread_write()`,
  );
  onTestFinished(async () => {
    await sql.query(`drop trigger fail_thread_write on junior_threads`);
    await sql.query(`drop function fail_thread_write()`);
    await sql.query(`drop sequence fail_thread_write_count`);
  });
}
