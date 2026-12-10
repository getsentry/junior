import { onTestFinished } from "vitest";
import type { JuniorSqlExecutor } from "@/db/db";

/**
 * Make the database refuse each `write` of a core Turn row that matches
 * `condition`, an SQL test on the new row, until `release` or the end of the
 * test. A refused write rolls back the transaction that made it.
 */
export async function failTurnWrites(
  sql: JuniorSqlExecutor,
  write: "insert" | "update",
  condition: string,
): Promise<{ release: () => Promise<void> }> {
  await sql.query(
    `create function fail_turn_write() returns trigger language plpgsql as $$ begin raise exception 'turn write failed'; end $$`,
  );
  await sql.query(
    `create trigger fail_turn_write after ${write} on junior_turns for each row when (${condition}) execute function fail_turn_write()`,
  );
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await sql.query(`drop trigger fail_turn_write on junior_turns`);
    await sql.query(`drop function fail_turn_write()`);
  };
  onTestFinished(release);
  return { release };
}
