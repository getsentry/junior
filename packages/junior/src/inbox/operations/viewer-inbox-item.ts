import type { User } from "@sentry/junior-plugin-api";
import { throwApiError } from "@/api/http";
import type { AppContext } from "@/app/context-types";
import {
  INBOX_ITEM_ERROR_STATUS,
  InboxItemActionError,
  readInboxItemForUser,
} from "@/inbox/actions";
import type { InboxItem } from "@/inbox/store";

export async function viewerInboxItem(
  app: Pick<AppContext, "plugins" | "sql">,
  viewer: User,
  id: string,
): Promise<InboxItem> {
  try {
    return await readInboxItemForUser(app, viewer, id);
  } catch (error) {
    if (error instanceof InboxItemActionError) {
      throwApiError(INBOX_ITEM_ERROR_STATUS[error.code], error.message, error);
    }
    throw error;
  }
}
