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
import { wakeDelaySeconds } from "./engine-clock";

// Marks the fixture's own call that brings a retried message back.
const RETRY_NOW = "x-fixture-retry-now";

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
  let failedPushes = 0;
  // When each delayed send is due.
  const sendDueAtMs: number[] = [];
  // The app sets a lease's end with PATCH and acks its message with DELETE.
  // Each retry's lease, with when it would end.
  const retryLeases = new Map<string, number>();
  // Each lease whose message a consumer handed back, by a retry directive or
  // a failed push, rather than acknowledged.
  const retriedLeases = new Set<string>();
  const note = ({ request }: { request: Request }) => {
    if (!request.url.startsWith(turnQueue.url.origin)) return;
    if (options.ignore?.(request)) return;
    const lease = new URL(request.url).pathname.match(/^.*\/lease\/[^/]+/)?.[0];
    if (
      lease &&
      request.method === "PATCH" &&
      !request.headers.has(RETRY_NOW)
    ) {
      retryLeases.set(lease, Date.now());
      retriedLeases.add(lease);
      void request
        .clone()
        .json()
        .then((body: { visibilityTimeoutSeconds?: number }) => {
          if (!retryLeases.has(lease)) return;
          retryLeases.set(
            lease,
            Date.now() + (body.visibilityTimeoutSeconds ?? 0) * 1000,
          );
        });
    }
    if (lease && request.method === "DELETE") {
      retryLeases.delete(lease);
      retriedLeases.delete(lease);
    }
    if (lease) return;
    if (
      request.headers
        .get("vqs-idempotency-key")
        ?.startsWith(WAIT_WAKE_KEY_PREFIX)
    ) {
      return;
    }
    const due = Date.now() + wakeDelaySeconds(request) * 1000;
    sendDueAtMs.push(due);
    dueAtMs = Math.max(dueAtMs, due);
  };
  // The leases that end no later than the next delayed send that is not due.
  const retriesBeforeNextSend = () => {
    const now = Date.now();
    const nextSend = Math.min(
      ...sendDueAtMs.filter((due) => due > now),
      Number.POSITIVE_INFINITY,
    );
    return [...retryLeases].flatMap(([lease, endsAtMs]) =>
      endsAtMs <= nextSend ? [lease] : [],
    );
  };
  // The lease of each received message, by consumer group and message id,
  // so a push whose handler threw can bring its message back. Its lease
  // holds the message until the visibility timeout ends, as the real queue's
  // redelivery does. Each group of a topic receives the same message id.
  const receivedLeases = new Map<string, Promise<string | undefined>>();
  const noteReceive = ({
    request,
    response,
  }: {
    request: Request;
    response: Response;
  }) => {
    if (!request.url.startsWith(turnQueue.url.origin)) return;
    const received = new URL(request.url).pathname.match(
      /^(.*\/consumer\/([^/]+))\/id\/([^/]+)$/,
    );
    if (request.method !== "POST" || !received || !response.ok) return;
    receivedLeases.set(
      `${decodeURIComponent(received[2]!)}/${decodeURIComponent(received[3]!)}`,
      response
        .clone()
        .text()
        .then((body) => {
          const receipt = body.match(/Vqs-Receipt-Handle: (\S+)/)?.[1];
          return receipt && `${received[1]}/lease/${receipt}`;
        }),
    );
  };
  mswServer.events.on("request:start", note);
  mswServer.events.on("response:bypass", noteReceive);
  return {
    /** When the last delayed send that the server holds is due. */
    dueAtMs: () => dueAtMs,
    /**
     * Treat the lease of a message whose push failed, because its handler
     * threw, as a retry's lease.
     */
    pushFailed: async (push: { consumerGroup: string; messageId: string }) => {
      const lease = await receivedLeases.get(
        `${push.consumerGroup}/${push.messageId}`,
      );
      if (lease) {
        retryLeases.set(lease, 0);
        retriedLeases.add(lease);
        failedPushes += 1;
      }
    },
    /**
     * How many pushes failed, so the real queue would deliver their message
     * again only after its visibility timeout.
     */
    failedPushes: () => failedPushes,
    /**
     * How many deliveries a consumer handed back to the queue, by a retry
     * directive or a failed push, instead of acknowledging them.
     */
    retries: () => retriedLeases.size,
    /**
     * Whether a message waits for its retry's lease to end, and no delayed
     * send is due before then.
     */
    hasRetries: () => retriesBeforeNextSend().length > 0,
    /**
     * End each retry's lease that would end before the next delayed send, so
     * its message comes back now. A retry's backoff is not behavior, but its
     * order with a delayed send is.
     */
    retryNow: async () => {
      const leases = retriesBeforeNextSend();
      for (const lease of leases) retryLeases.delete(lease);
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
    stop: () => {
      mswServer.events.removeListener("request:start", note);
      mswServer.events.removeListener("response:bypass", noteReceive);
    },
  };
}
