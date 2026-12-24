import type { SlackAdapter } from "@chat-adapter/slack";
import type { AppContext } from "@/app/context-types";
import { createSlackSender } from "@/chat/slack/reply-sender";
import { findTurnInputs } from "@/core/turn/inbox";
import type { Delivery } from "@/delivery/deliver";
import { loadPendingMessageCards } from "@/threads/actions/pending-cards";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";

export function createDeploymentDelivery(
  app: Parameters<typeof loadPendingMessageCards>[0] &
    Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  args: {
    getSlackAdapter: () => SlackAdapter;
  },
): Delivery {
  const sendToSlack = createSlackSender(app, args);
  return {
    send: async ({ replyEventSeq, turnId, ...reply }) => {
      const { destination } = reply;
      if (destination.platform === "slack") {
        return sendToSlack({
          ...reply,
          destination,
          ...(replyEventSeq === undefined
            ? undefined
            : {
                cards: await loadPendingMessageCards(
                  app,
                  reply.threadId,
                  replyEventSeq,
                ),
                replyAttribution: await turnReplyAttribution(app, turnId),
              }),
        });
      }
      throw new Error(`No sender for ${destination.platform} Destinations`);
    },
  };
}

async function turnReplyAttribution(
  app: Pick<AppContext, "sql">,
  turnId: string,
) {
  const [first] = await findTurnInputs({ executor: app.sql }, turnId);
  return first && turnInputPayloadSchema.parse(first.payload).replyAttribution;
}
