import * as z from "zod";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";
import type { AppContext } from "@/app/context-types";

const dndInfoSchema = z.object({
  dnd_enabled: z.boolean(),
  next_dnd_start_ts: z.number(),
  next_dnd_end_ts: z.number(),
});

export async function isSlackDndActive(
  app: Pick<AppContext, "config">,
  userId: string,
  nowMs: number,
  signal?: AbortSignal,
): Promise<boolean | undefined> {
  let response: unknown;
  try {
    response = await withSlackRetries(
      () => getSlackClient(app).dnd.info({ user: userId }),
      3,
      { action: "dnd.info", idempotent: true, signal },
    );
  } catch (error) {
    if (error instanceof SlackActionError) return undefined;
    throw error;
  }
  const dnd = dndInfoSchema.parse(response);
  return (
    dnd.dnd_enabled &&
    nowMs >= dnd.next_dnd_start_ts * 1000 &&
    nowMs < dnd.next_dnd_end_ts * 1000
  );
}
