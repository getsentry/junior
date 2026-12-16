import type { AppContext } from "@/app/context";
import type { Hono } from "hono";
import type { JuniorApiEnv } from "@/api/route";
import { actOnInboxItem } from "./dashboard-requests";
import type { InboxItemActionInput } from "./inputs";
import { insertWebInboxItem } from "./insert";

export async function actOnWebInboxItem(
  app: AppContext,
  api: Hono<JuniorApiEnv>,
  input: InboxItemActionInput,
  conversation: { conversationId: string; viewerEmail: string },
): Promise<void> {
  const { id } =
    "id" in input.item
      ? input.item
      : await insertWebInboxItem(app, { item: input.item, ...conversation });
  await actOnInboxItem(api, {
    ...input,
    id,
    viewerEmail: conversation.viewerEmail,
  });
}
