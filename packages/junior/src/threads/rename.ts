import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setThreadTitle } from "@/threads/sql/title";
import { throwApiError } from "@/api/http";
import { readThreadAccessFromSql } from "./access";

export async function renameThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  body: { title: string },
): Promise<{ title: string }> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const title = await setThreadTitle(app.sql, conversationId, body.title);
  if (!title) throwApiError(404, "Conversation not found.");
  return { title };
}
