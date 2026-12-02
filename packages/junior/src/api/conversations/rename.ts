import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setConversationTitle } from "@/chat/conversations/sql/title";
import { throwApiError } from "../http";
import type {
  RenameConversationBody,
  RenameConversationResponse,
} from "../schema/conversation-title";
import { readConversationAccessFromSql } from "./access";

/**
 * Rename one conversation. The title is shared, so only a participant can
 * change it, the same as pin and archive. Automatic titles are set once, so a
 * later Turn keeps this title.
 */
export async function renameConversation(
  app: Pick<AppContext, "sql">,
  viewer: User,
  conversationId: string,
  body: RenameConversationBody,
): Promise<RenameConversationResponse> {
  const access = await readConversationAccessFromSql(
    app.sql.db(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const title = await setConversationTitle(app.sql, conversationId, body.title);
  if (!title) throwApiError(404, "Conversation not found.");
  return { title };
}
