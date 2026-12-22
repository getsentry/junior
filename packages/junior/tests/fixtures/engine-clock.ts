import { sql } from "drizzle-orm";
import { bypass, http, HttpResponse, passthrough } from "msw";
import type { AppContext } from "@/app/context";
import { WAIT_WAKE_KEY_PREFIX } from "@/core/turn/wait";
import { juniorTurnInbox, juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { mswServer } from "../msw/server";

export const wakeDelaySeconds = (request: Request) =>
  Number(request.headers.get("vqs-delay-seconds") ?? 0);

const HELD_KEY_PREFIXES = [
  "hold:",
  WAIT_WAKE_KEY_PREFIX,
  "cache-warmup_",
  "plugin-task-start_",
];

export function holdCoreWakes(queueOrigin: string | undefined) {
  const held = new Set<{ dueAtMs: number; request: Request }>();
  const isHeld = (request: Request) => {
    const key = request.headers.get("vqs-idempotency-key") ?? "";
    return (
      HELD_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
      wakeDelaySeconds(request) > 0
    );
  };
  if (queueOrigin) {
    mswServer.use(
      http.post(`${queueOrigin}/*`, ({ request }) => {
        if (!isHeld(request)) return passthrough();
        held.add({
          dueAtMs: Date.now() + wakeDelaySeconds(request) * 1000,
          request: request.clone(),
        });
        return new HttpResponse(null, { status: 202 });
      }),
    );
  }
  const sendDue = async () => {
    for (const wake of held) {
      if (wake.dueAtMs > Date.now()) continue;
      held.delete(wake);
      const headers = new Headers(wake.request.headers);
      headers.delete("vqs-delay-seconds");
      const response = await fetch(
        bypass(wake.request.url, {
          method: "POST",
          headers,
          body: await wake.request.arrayBuffer(),
        }),
      );
      if (!response.ok) {
        throw new Error(`The queue server returned ${response.status}`);
      }
    }
  };
  return { isHeld, sendDue };
}

export async function moveCoreTimesBack(
  app: Pick<AppContext, "sql">,
  seconds: number,
): Promise<void> {
  const db = app.sql.db();
  const back = sql`${seconds}::integer * interval '1 second'`;
  await db
    .update(juniorTurnInbox)
    .set({ createdAt: sql`${juniorTurnInbox.createdAt} - ${back}` });
  await db.update(juniorTurns).set({
    notBefore: sql`${juniorTurns.notBefore} - ${back}`,
    waitUntil: sql`${juniorTurns.waitUntil} - ${back}`,
    leaseExpiresAt: sql`${juniorTurns.leaseExpiresAt} - ${back}`,
    endedAt: sql`${juniorTurns.endedAt} - ${back}`,
  });
  await db.update(juniorTurnOutbox).set({
    createdAt: sql`${juniorTurnOutbox.createdAt} - ${back}`,
    updatedAt: sql`${juniorTurnOutbox.updatedAt} - ${back}`,
    nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - ${back}`,
  });
}
