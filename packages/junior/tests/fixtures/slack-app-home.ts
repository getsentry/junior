// The person's App Home in Slack, for an engine fixture: Slack sends the
// interactions of its view to the app's Slack webhook.
import { TEST_USER_ID } from "./slack/factories/ids";
import { createSlackWebhookTestClient } from "./slack/webhook-client";

const SLACK_TEAM_ID = "T123";

/**
 * The test user presses Disconnect for `provider` on their App Home. Sends
 * it to `request`, the fixture's app.
 */
export async function disconnectOnAppHome(
  request: (path: string, init: RequestInit) => Promise<Response>,
  provider: string,
): Promise<void> {
  const slack = createSlackWebhookTestClient({
    signingSecret: process.env["SLACK_SIGNING_SECRET"] ?? "",
  });
  const payload = {
    type: "block_actions",
    team: { id: SLACK_TEAM_ID },
    trigger_id: "trigger-app-home",
    user: { id: TEST_USER_ID, team_id: SLACK_TEAM_ID },
    view: { type: "home" },
    actions: [
      {
        action_id: "app_home_disconnect",
        action_ts: String(Date.now() / 1000),
        type: "button",
        value: provider,
      },
    ],
  };
  const signed = slack.form(
    new URLSearchParams({ payload: JSON.stringify(payload) }),
  );
  const response = await request(new URL(signed.url).pathname, {
    method: "POST",
    headers: signed.headers,
    body: await signed.text(),
  });
  if (response.status !== 200) {
    throw new Error(`Slack webhook returned ${response.status}`);
  }
}
