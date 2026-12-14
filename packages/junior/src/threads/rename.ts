import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setThreadTitle } from "@/threads/sql/title";
import { throwApiError } from "@/api/http";
import { readThreadAccessFromSql } from "./access";

/**
 * Rename one conversation. The title is shared, so only a participant can
 * change it, the same as pin and archive. Automatic titles are set once, so a
 * later Turn keeps this title.
 */
export async function renameThread(
  app: Pick<AppContext, "sql">,
  viewer: User,
  threadId: string,
  body: { title: string },
): Promise<{ title: string }> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  if (!access.get(threadId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const title = await setThreadTitle(app.sql, threadId, body.title);
  if (!title) throwApiError(404, "Conversation not found.");
  return { title };
}
