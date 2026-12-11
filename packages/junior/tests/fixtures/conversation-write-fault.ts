import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

/**
 * Make the database refuse the first insert or update of a Conversation row
 * that matches `condition`, an SQL test on the new row, until the test ends.
 */
export async function failFirstConversationWrite(
  sql: JuniorSqlExecutor,
  condition: string,
) {
  // A sequence keeps its count when the failed write rolls back.
  await sql.query(`create sequence fail_conversation_write_count`);
  await sql.query(
    `create function fail_conversation_write() returns trigger language plpgsql as $$ begin if nextval('fail_conversation_write_count') = 1 then raise exception 'conversation write failed'; end if; return new; end $$`,
  );
  await sql.query(
    `create trigger fail_conversation_write before insert or update on junior_conversations for each row when (${condition}) execute function fail_conversation_write()`,
  );
  onTestFinished(async () => {
    await sql.query(
      `drop trigger fail_conversation_write on junior_conversations`,
    );
    await sql.query(`drop function fail_conversation_write()`);
    await sql.query(`drop sequence fail_conversation_write_count`);
  });
}
