import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { usersInfoOk } from "./slack/factories/api";
import { TEST_BOT_USER_ID } from "./slack/factories/ids";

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
