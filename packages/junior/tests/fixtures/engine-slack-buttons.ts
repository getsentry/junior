import { slackApiOutbox } from "./slack-api-outbox";
import { TEST_CHANNEL_ID, TEST_USER_ID } from "./slack/factories/ids";
import type { createSlackWebhookTestClient } from "./slack/webhook-client";

type SlackElement = { action_id?: string; value?: string };

function parsed<T>(value: unknown, empty: T): T {
  return (
    typeof value === "string" ? JSON.parse(value) : (value ?? empty)
  ) as T;
}

/** The engine fixture's Slack button presses on Junior's cards and previews. */
export function createSlackButtons(args: {
  request: (request: Request) => Response | Promise<Response>;
  slack: ReturnType<typeof createSlackWebhookTestClient>;
  slackTeamId: string;
  slackTs: (label: string) => string;
}) {
  const press = async (press: {
    actionId: string;
    message?: { thread_ts: string; ts: string };
    value: string;
  }) => {
    const payload: Record<string, unknown> = {
      type: "block_actions",
      team: { id: args.slackTeamId },
      trigger_id: "trigger-parity",
      user: { id: TEST_USER_ID, team_id: args.slackTeamId },
      channel: { id: TEST_CHANNEL_ID },
      actions: [
        {
          action_id: press.actionId,
          action_ts: args.slackTs("press"),
          type: "button",
          value: press.value,
        },
      ],
    };
    if (press.message) payload["message"] = press.message;
    const response = await args.request(
      args.slack.form(
        new URLSearchParams({ payload: JSON.stringify(payload) }),
      ),
    );
    if (response.status !== 200) {
      throw new Error(`Slack webhook returned ${response.status}`);
    }
  };
  return {
    /** A person presses a button of Junior's latest card in a thread. */
    pressSlackButton: async (button: {
      actionId: string;
      threadTs: string;
    }) => {
      const threadTs = args.slackTs(button.threadTs);
      const value = slackApiOutbox
        .messages()
        .filter((call) => call.params["thread_ts"] === threadTs)
        .flatMap((call) =>
          parsed<Array<{ elements?: SlackElement[] }>>(
            call.params["blocks"],
            [],
          ).flatMap((block) => block.elements ?? []),
        )
        .filter((element) => element.action_id === button.actionId)
        .at(-1)?.value;
      if (!value) {
        throw new Error(`No card in the thread has ${button.actionId}`);
      }
      await press({
        actionId: button.actionId,
        message: { ts: args.slackTs("card"), thread_ts: threadTs },
        value,
      });
    },
    /**
     * A person presses a button of Junior's latest link preview of `url`,
     * such as "Continue here", in the channel.
     */
    pressUnfurlButton: async (button: { actionId: string; url: string }) => {
      const previews = parsed<
        Record<string, { blocks: Array<{ elements?: SlackElement[] }> }>
      >(slackApiOutbox.calls("chat.unfurl").at(-1)?.params["unfurls"], {});
      const value = previews[button.url]?.blocks
        .flatMap((block) => block.elements ?? [])
        .find((element) => element.action_id === button.actionId)?.value;
      if (!value) {
        throw new Error(`No preview of ${button.url} has ${button.actionId}`);
      }
      await press({ actionId: button.actionId, value });
    },
  };
}
