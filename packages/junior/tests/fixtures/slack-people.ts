// Several people in the engine fixture's Slack workspace: each Slack user
// has their own email, so their own Junior User, and mentions Junior from
// any channel.
import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { usersInfoOk } from "./slack/factories/api";
import { TEST_BOT_USER_ID } from "./slack/factories/ids";

/** Each Slack user's profile has its own email, such as `u0other@…`. */
export function slackPeopleHaveOwnEmails(): void {
  mswServer.use(
    http.get("https://slack.com/api/users.info", ({ request }) => {
      const user = new URL(request.url).searchParams.get("user") ?? "";
      return HttpResponse.json(
        usersInfoOk({
          userId: user,
          email: `${user.toLowerCase()}@example.com`,
        }),
      );
    }),
  );
}

/**
 * `user` mentions Junior in `channel`, as Slack sends it: an `app_mention`
 * and a `message` with one ts.
 */
export async function mentionAs(
  fixture: {
    slackEvent: (event: Record<string, unknown>) => Promise<string>;
    slackTs: (label: string) => string;
  },
  args: { user: string; channel: string; text: string; ts: string },
): Promise<void> {
  const message = {
    user: args.user,
    channel: args.channel,
    text: `<@${TEST_BOT_USER_ID}> ${args.text}`,
    ts: fixture.slackTs(args.ts),
    event_ts: fixture.slackTs(args.ts),
  };
  await fixture.slackEvent({ ...message, type: "app_mention" });
  await fixture.slackEvent({
    ...message,
    type: "message",
    channel_type: "channel",
  });
}
