import { getSlackClient } from "@/chat/slack/client";
import type { AppContext } from "@/app/context-types";

export async function resolveBotSlackTeamId(
  app: Pick<AppContext, "config" | "slackBotTeamIds">,
): Promise<string | undefined> {
  const token = app.config.slack.botToken;
  if (!token) return undefined;
  const teamIdsByToken = app.slackBotTeamIds;
  let pending = teamIdsByToken.get(token);
  if (!pending) {
    pending = getSlackClient(app)
      .auth.test()
      .then((result) => {
        const teamId = result.team_id?.trim();
        if (!teamId) {
          throw new Error("Slack auth.test did not return a team id");
        }
        return teamId;
      });
    teamIdsByToken.set(token, pending);
    pending.catch(() => teamIdsByToken.delete(token));
  }
  return await pending;
}
