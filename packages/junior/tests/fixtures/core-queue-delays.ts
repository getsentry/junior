/**
 * The work that core's local Turn queue server holds without a push, for the
 * fixtures that wait until a whole app is idle: the parity engine fixture and
 * the eval agent fixture. A delayed send comes back when it is due. A message
 * whose consumer asked to retry it, such as a Slack receipt that waits for its
 * Turn's replies, comes back when its lease ends.
 */
import type { LocalVercelQueueServer } from "@/chat/queue/local-server";
import { WAIT_WAKE_KEY_PREFIX } from "@/core/turn/wait";
import { mswServer } from "../msw/server";

// Marks the fixture's own call that brings a retried message back.
const RETRY_NOW = "x-fixture-retry-now";

/** The delay of a send to the queue server, in seconds. */
export function queueDelaySeconds(request: Request): number {
  return Number(request.headers.get("vqs-delay-seconds") ?? 0);
}

/**
 * Watch the delayed sends and the retry leases of `turnQueue`. `ignore`
 * skips sends that the fixture holds itself. A wake at the end of a wait,
 * such as a sign-in's, comes after the test, so it is skipped too.
 */
export function watchCoreQueueDelays(
  turnQueue: LocalVercelQueueServer,
  options: { ignore?: (request: Request) => boolean } = {},
) {
  let dueAtMs = 0;
  // The app sets a lease's end with PATCH and acks its message with DELETE.
  const retryLeases = new Set<string>();
  const note = ({ request }: { request: Request }) => {
    if (!request.url.startsWith(turnQueue.url.origin)) return;
    if (options.ignore?.(request)) return;
    const lease = new URL(request.url).pathname.match(/^.*\/lease\/[^/]+/)?.[0];
    if (
      lease &&
      request.method === "PATCH" &&
      !request.headers.has(RETRY_NOW)
    ) {
      retryLeases.add(lease);
    }
    if (lease && request.method === "DELETE") retryLeases.delete(lease);
    if (lease) return;
    if (
      request.headers
        .get("vqs-idempotency-key")
        ?.startsWith(WAIT_WAKE_KEY_PREFIX)
    ) {
      return;
    }
    dueAtMs = Math.max(dueAtMs, Date.now() + queueDelaySeconds(request) * 1000);
  };
  mswServer.events.on("request:start", note);
  return {
    /** When the last delayed send that the server holds is due. */
    dueAtMs: () => dueAtMs,
    /** Whether a message waits for its retry's lease to end. */
    hasRetries: () => retryLeases.size > 0,
    /**
     * End each retry's lease, so its message comes back now. A retry's
     * backoff is not behavior.
     */
    retryNow: async () => {
      const leases = [...retryLeases];
      retryLeases.clear();
      for (const lease of leases) {
        // A lease that ended meanwhile answers 409, and has nothing to retry.
        await fetch(new URL(`${lease}/visibility`, turnQueue.url.origin), {
          method: "PATCH",
          headers: {
            authorization: "Bearer fixture",
            [RETRY_NOW]: "1",
            "content-type": "application/json",
          },
          body: JSON.stringify({ visibilityTimeoutSeconds: 0 }),
        });
      }
    },
    /** Stop watching. */
    stop: () => mswServer.events.removeListener("request:start", note),
  };
}
