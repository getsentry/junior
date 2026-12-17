import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

export async function failFirstTurnInboxInsert(sql: JuniorSqlExecutor) {
  await sql.query(`create sequence fail_turn_inbox_insert_count`);
  await sql.query(
    `create function fail_turn_inbox_insert() returns trigger language plpgsql as $$ begin if nextval('fail_turn_inbox_insert_count') = 1 then raise exception 'turn inbox write failed'; end if; return new; end $$`,
  );
  await sql.query(
    `create trigger fail_turn_inbox_insert before insert on junior_turn_inbox for each row execute function fail_turn_inbox_insert()`,
  );
  onTestFinished(async () => {
    await sql.query(`drop trigger fail_turn_inbox_insert on junior_turn_inbox`);
    await sql.query(`drop function fail_turn_inbox_insert()`);
    await sql.query(`drop sequence fail_turn_inbox_insert_count`);
  });
}
