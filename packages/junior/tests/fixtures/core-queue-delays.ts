import type { LocalVercelQueueServer } from "@/chat/queue/local-server";
import { WAIT_WAKE_KEY_PREFIX } from "@/core/turn/wait";
import { mswServer } from "../msw/server";
import { wakeDelaySeconds } from "./engine-clock";

const RETRY_NOW = "x-fixture-retry-now";

export function watchCoreQueueDelays(
  turnQueue: LocalVercelQueueServer,
  options: { ignore?: (request: Request) => boolean } = {},
) {
  let dueAtMs = 0;
  let failedPushes = 0;
  const sendDueAtMs: number[] = [];
  const retryLeases = new Map<string, number>();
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
    dueAtMs: () => dueAtMs,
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
    failedPushes: () => failedPushes,
    retries: () => retriedLeases.size,
    hasRetries: () => retriesBeforeNextSend().length > 0,
    retryNow: async () => {
      const leases = retriesBeforeNextSend();
      for (const lease of leases) retryLeases.delete(lease);
      for (const lease of leases) {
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
    stop: () => {
      mswServer.events.removeListener("request:start", note);
      mswServer.events.removeListener("response:bypass", noteReceive);
    },
  };
}
