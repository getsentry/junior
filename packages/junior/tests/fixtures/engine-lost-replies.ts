// A reply whose send is lost, on each engine. Core sends a Turn's replies
// from its Turn-ended message, which the queue can lose after it took it.
// Main posts each reply in its run, so its worker dies as it posts.
import { http } from "msw";
import { JUNIOR_TURN_ENDED_CALLBACK_ROUTE } from "@/deployment";
import { mswServer } from "../msw/server";
import { postedText } from "./slack-post-faults";

/** Loses the send of a reply on core's queue or with main's worker. */
export function createLostReplies(args: {
  core: boolean;
  loseWorker: () => Promise<never>;
}) {
  let dropTurnEnded = false;
  return {
    /** Runs one push to the app, unless the queue lost its message. */
    push: async (
      request: Request,
      send: () => Promise<Response>,
    ): Promise<Response> => {
      const path = new URL(request.url).pathname;
      if (dropTurnEnded && path === JUNIOR_TURN_ENDED_CALLBACK_ROUTE) {
        dropTurnEnded = false;
        return new Response(null, { status: 200 });
      }
      return await send();
    },
    /** The send of the next reply of `text` is lost. */
    loseNextReplySend: (text: string) => {
      if (args.core) {
        dropTurnEnded = true;
        return;
      }
      let lost = false;
      mswServer.use(
        http.post(
          "https://slack.com/api/chat.postMessage",
          async ({ request }) => {
            if (lost || (await postedText(request)) !== text) return undefined;
            lost = true;
            return await args.loseWorker();
          },
        ),
      );
    },
  };
}
