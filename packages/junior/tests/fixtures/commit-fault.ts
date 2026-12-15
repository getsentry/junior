import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

export async function failFirstCommit(
  sql: JuniorSqlExecutor,
  table: string,
  condition: string,
): Promise<void> {
  await sql.query(`create sequence fail_first_commit_count`);
  await sql.query(
    `create function fail_first_commit() returns trigger language plpgsql as $$ begin if nextval('fail_first_commit_count') = 1 then raise exception 'commit failed'; end if; return null; end $$`,
  );
  await sql.query(
    `create constraint trigger fail_first_commit after insert on ${table} deferrable initially deferred for each row when (${condition}) execute function fail_first_commit()`,
  );
  onTestFinished(async () => {
    await sql.query(`drop trigger fail_first_commit on ${table}`);
    await sql.query(`drop function fail_first_commit()`);
    await sql.query(`drop sequence fail_first_commit_count`);
  });
}
