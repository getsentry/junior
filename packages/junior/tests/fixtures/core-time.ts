// Time in the engine fixture on core: core's queue server delays wakes in
// real time, and core compares its Turn times with Postgres' clock. The test
// clock moves neither, so the fixture holds the wakes and moves the times.
import { sql } from "drizzle-orm";
import { bypass, http, HttpResponse, passthrough } from "msw";
import type { AppContext } from "@/app/context";
import { WAIT_WAKE_KEY_PREFIX } from "@/core/turn/wait";
import { juniorTurnInbox, juniorTurnOutbox, juniorTurns } from "@/db/schema";
import { mswServer } from "../msw/server";

/** The delay that a queue send asks for. */
export const wakeDelaySeconds = (request: Request) =>
  Number(request.headers.get("vqs-delay-seconds") ?? 0);

/**
 * Hold, until `sendDue` finds them due, the delayed wakes of a held input,
 * such as at the end of an Event's wait, and at a Turn's `wait_until`.
 * `placeInputs` in `src/core/turn/schedule.ts` keys the first `hold:`.
 * Without `queueOrigin`, the app has no core queue and nothing is held.
 */
export function holdCoreWakes(queueOrigin: string | undefined) {
  const held = new Set<{ dueAtMs: number; request: Request }>();
  const isHeld = (request: Request) => {
    const key = request.headers.get("vqs-idempotency-key") ?? "";
    return (
      (key.startsWith("hold:") || key.startsWith(WAIT_WAKE_KEY_PREFIX)) &&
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
        // Vercel Queues' reply to a message that it accepted with no id.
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

/**
 * Move back the times that core compares with Postgres' clock: inbox rows,
 * retry backoffs, waits, leases and reply retries.
 */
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
  });
  await db
    .update(juniorTurnOutbox)
    .set({ nextAttemptAt: sql`${juniorTurnOutbox.nextAttemptAt} - ${back}` });
}
