import { JUNIOR_TURN_ENDED_CALLBACK_ROUTE } from "@/deployment";

export function createLostReplies() {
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
    loseNextReplySend: () => {
      dropTurnEnded = true;
    },
  };
}
