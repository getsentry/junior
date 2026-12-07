// Holds that keep one step of core's work waiting while a test sends more
// input, so the passive route runs inside a window that is usually short.
import { http } from "msw";
import {
  JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
  JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
} from "@/deployment";
import { mswServer } from "../msw/server";

const WAIT_MS = 10_000;

/**
 * Holds core's Turn wakes or Slack's posts until the passive route runs.
 * Main has no passive route consumer, so with `core` false a hold ends with
 * `send`.
 */
export function createEngineHolds({ core }: { core: boolean }) {
  let wakeGate: Promise<void> | undefined;
  const routeRan: Array<() => void> = [];

  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { closed, open };
  };

  /** Resolves once the passive route has run after this call. */
  const nextPassiveRoute = async () => {
    if (!core) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      new Promise<void>((resolve) => routeRan.push(resolve)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The passive route did not run")),
          WAIT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };

  return {
    /** Runs one push to the app, held while its route is held. */
    push: async (
      request: Request,
      send: () => Promise<Response> | Response,
    ) => {
      const path = new URL(request.url).pathname;
      if (path === JUNIOR_TURN_WAKE_CALLBACK_ROUTE) await wakeGate;
      const response = await send();
      if (path === JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE) {
        for (const resolve of routeRan.splice(0)) resolve();
      }
      return response;
    },
    /**
     * Holds Turn wakes while `send` runs, then until the passive route runs,
     * so an accepted input waits for its Turn when the route checks.
     */
    wakes: async (send: () => Promise<void>) => {
      const { closed, open } = gate();
      wakeGate = closed;
      try {
        await Promise.all([nextPassiveRoute(), send()]);
      } finally {
        wakeGate = undefined;
        open();
      }
    },
    /**
     * Holds Junior's Slack posts while `send` runs, then until the passive
     * route runs, so a sent reply's outbox row stays pending meanwhile.
     */
    posts: async (send: (posted: Promise<void>) => Promise<void>) => {
      const { closed, open } = gate();
      const requested = gate();
      mswServer.use(
        http.post("https://slack.com/api/chat.postMessage", async () => {
          requested.open();
          await closed;
          // Falls through to the Slack handler, which records the post.
          return undefined;
        }),
      );
      try {
        await Promise.all([nextPassiveRoute(), send(requested.closed)]);
      } finally {
        open();
      }
    },
  };
}
