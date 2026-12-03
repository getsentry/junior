import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

/**
 * Make the database refuse to save the first Conversation event that matches
 * `condition`, an SQL test on the new row, until the test ends.
 */
export async function failFirstEventInsert(
  sql: JuniorSqlExecutor,
  condition: string,
) {
  // A sequence keeps its count when the failed insert rolls back.
  await sql.query(`create sequence fail_event_insert_count`);
  await sql.query(
    `create function fail_event_insert() returns trigger language plpgsql as $$ begin if nextval('fail_event_insert_count') = 1 then raise exception 'event write failed'; end if; return new; end $$`,
  );
  await sql.query(
    `create trigger fail_event_insert before insert on junior_conversation_events for each row when (${condition}) execute function fail_event_insert()`,
  );
  onTestFinished(async () => {
    await sql.query(
      `drop trigger fail_event_insert on junior_conversation_events`,
    );
    await sql.query(`drop function fail_event_insert()`);
    await sql.query(`drop sequence fail_event_insert_count`);
  });
}
