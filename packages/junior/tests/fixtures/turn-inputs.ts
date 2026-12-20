import { asc } from "drizzle-orm";
import type { AppContext } from "@/app/context";
import { juniorTurnInbox } from "@/db/schema";

export async function turnInputs(app: Pick<AppContext, "sql">) {
  return await app.sql
    .db()
    .select({
      threadId: juniorTurnInbox.threadId,
      payload: juniorTurnInbox.payload,
    })
    .from(juniorTurnInbox)
    .orderBy(asc(juniorTurnInbox.createdAt));
}
