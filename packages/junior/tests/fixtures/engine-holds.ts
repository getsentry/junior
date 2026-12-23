import { http } from "msw";
import {
  JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE,
  JUNIOR_TURN_WAKE_CALLBACK_ROUTE,
} from "@/deployment";
import { mswServer } from "../msw/server";

const WAIT_MS = 10_000;

export function createEngineHolds() {
  let wakeGate: Promise<void> | undefined;
  let beforeWake: (() => Promise<void>) | undefined;
  const routeRan: Array<() => void> = [];

  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { closed, open };
  };

  const nextPassiveRoute = async () => {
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
    push: async (
      request: Request,
      send: () => Promise<Response> | Response,
    ) => {
      const path = new URL(request.url).pathname;
      if (path === JUNIOR_TURN_WAKE_CALLBACK_ROUTE) {
        await wakeGate;
        await beforeWake?.();
      }
      const response = await send();
      if (path === JUNIOR_SLACK_PASSIVE_ROUTE_CALLBACK_ROUTE) {
        for (const resolve of routeRan.splice(0)) resolve();
      }
      return response;
    },
    beforeWakes: (run: () => Promise<void>) => {
      beforeWake = run;
    },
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
    posts: async (send: (posted: Promise<void>) => Promise<void>) => {
      const { closed, open } = gate();
      const requested = gate();
      mswServer.use(
        http.post("https://slack.com/api/chat.postMessage", async () => {
          requested.open();
          await closed;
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
