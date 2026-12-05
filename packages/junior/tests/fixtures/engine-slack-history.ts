// The Slack thread history of an engine fixture: `conversations.replies`
// answers with the messages people and apps sent in the thread.
import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { conversationsRepliesPage } from "./slack/factories/api";
import { TEST_CHANNEL_ID } from "./slack/factories/ids";

/** Serves `conversations.replies` from the messages that a test sends. */
export function createSlackHistory() {
  const messages: Array<Record<string, unknown>> = [];
  mswServer.use(
    http.post(
      "https://slack.com/api/conversations.replies",
      async ({ request }) => {
        const params = new URLSearchParams(await request.text());
        const threadTs = params.get("ts") ?? undefined;
        return HttpResponse.json(
          conversationsRepliesPage({
            messages: messages.filter(
              (message) =>
                message["channel"] === params.get("channel") &&
                message["thread_ts"] === threadTs,
            ),
            threadTs,
          }),
        );
      },
    ),
  );
  return {
    /** Adds a posted Slack event's message once. */
    record: (event: Record<string, unknown>) => {
      const { channel, text, ts } = event;
      const sentBefore = messages.some(
        (message) => message["ts"] === ts && message["channel"] === channel,
      );
      if (typeof text !== "string" || typeof ts !== "string" || sentBefore) {
        return;
      }
      messages.push({
        type: "message",
        channel,
        user: event["user"],
        text,
        ts,
        thread_ts: event["thread_ts"] ?? ts,
        ...(event["files"] ? { files: event["files"] } : undefined),
      });
    },
    /**
     * Another app posts `text` as blocks in the channel, which starts a
     * thread at `ts`. Slack sends Junior no event for it.
     */
    appMessage: (args: { text: string; ts: string }) => {
      messages.push({
        type: "message",
        channel: TEST_CHANNEL_ID,
        user: "U0APP",
        bot_id: "B0APP",
        text: "",
        attachments: [
          {
            blocks: [
              { type: "section", text: { type: "mrkdwn", text: args.text } },
            ],
          },
        ],
        ts: args.ts,
        thread_ts: args.ts,
      });
    },
  };
}
