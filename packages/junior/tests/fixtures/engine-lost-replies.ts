import { http } from "msw";
import { JUNIOR_TURN_ENDED_CALLBACK_ROUTE } from "@/deployment";
import { mswServer } from "../msw/server";
import { postedText } from "./slack-post-faults";

export function createLostReplies(args: {
  core: boolean;
  loseWorker: () => Promise<never>;
}) {
  let dropTurnEnded = false;
  return {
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
