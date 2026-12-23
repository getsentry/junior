import type { AppContext } from "@/app/context";
import type { Hono } from "hono";
import type { JuniorApiEnv } from "@/operations/route-env";
import { actOnInboxItem } from "./dashboard-requests";
import type { InboxItemActionInput } from "./inputs";
import { insertWebInboxItem } from "./insert";

export async function actOnWebInboxItem(
  app: AppContext,
  api: Hono<JuniorApiEnv>,
  input: InboxItemActionInput,
  conversation: { threadId: string; viewerEmail: string },
): Promise<void> {
  const { id } = await insertWebInboxItem(app, { ...input, ...conversation });
  await actOnInboxItem(api, {
    ...input,
    id,
    viewerEmail: conversation.viewerEmail,
  });
}
