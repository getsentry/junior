import type { User } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ThreadsContext } from "@/threads/context";
import { throwApiError } from "@/operations/http";
import { readThreadAccessFromSql } from "@/threads/access";
import {
  canPauseThreadDelivery,
  pauseThreadDelivery,
  resumeThreadDelivery,
} from "@/threads/delivery-pause";

export async function setThreadDeliveryForViewer(
  app: CoreHooksContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    Pick<ThreadsContext, "stores">,
  viewer: User,
  threadId: string,
  body: { paused: boolean },
): Promise<{ paused: boolean }> {
  const { paused } = body;
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  const thread = access.get(threadId)?.isParticipant
    ? await app.stores.threads.get({ threadId })
    : undefined;
  if (!thread) throwApiError(404, "Thread not found.");
  if (!canPauseThreadDelivery(thread)) {
    throwApiError(409, "Only a conversation with a Slack thread can detach.");
  }
  const changed = paused
    ? await pauseThreadDelivery(app, threadId)
    : await resumeThreadDelivery(app, threadId);
  if (changed) {
    for (const { coreHooks } of app.coreRegistrations) {
      // oxlint-disable-next-line no-await-in-loop -- Tell one feature at a time, in order.
      await coreHooks?.threadDeliveryChanged?.({
        paused,
        person: viewer,
        thread,
      });
    }
  }
  return { paused };
}
