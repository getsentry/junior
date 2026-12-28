import * as z from "zod";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";
import type { AppContext } from "@/app/context-types";

const presenceSchema = z.object({ presence: z.enum(["active", "away"]) });

export async function isSlackUserActive(
  app: Pick<AppContext, "config">,
  userId: string,
): Promise<boolean | undefined> {
  let response: unknown;
  try {
    response = await withSlackRetries(
      () => getSlackClient(app).users.getPresence({ user: userId }),
      3,
      { action: "users.getPresence", idempotent: true },
    );
  } catch (error) {
    if (error instanceof SlackActionError) return undefined;
    throw error;
  }
  return presenceSchema.parse(response).presence === "active";
}
