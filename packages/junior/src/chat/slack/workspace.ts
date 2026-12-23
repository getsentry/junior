import type { SlackAdapter } from "@chat-adapter/slack";
import type { BaseContext } from "@/base-context";
import type { SlackWorkspace } from "@/chat/slack-workspace";
import { getSlackClient } from "@/chat/slack/client";
import { openSlackDirectMessage } from "@/chat/slack/outbound";
import {
  lookupActiveSlackWorkspaceMember,
  lookupSlackUserByEmail,
  lookupSlackUserProfile,
  searchSlackUsers,
} from "@/chat/slack/users";

export function createSlackWorkspace(
  app: Pick<BaseContext, "config"> & { slackAdapter: () => SlackAdapter },
): SlackWorkspace {
  const teamIdsByToken = new Map<string, Promise<string>>();
  return {
    botUserId: () => app.slackAdapter().botUserId,
    findActiveMember: async (userId, teamId, signal) =>
      await lookupActiveSlackWorkspaceMember(app, userId, teamId, signal),
    findUserByEmail: async (email) => await lookupSlackUserByEmail(app, email),
    openDirectMessage: async (userId) =>
      await openSlackDirectMessage(app, userId),
    readUser: async (userId, signal) =>
      await lookupSlackUserProfile(app, userId, signal),
    searchUsers: async (options) => await searchSlackUsers(app, options),
    async teamId() {
      const token = app.config.slack.botToken;
      if (!token) return undefined;
      let pending = teamIdsByToken.get(token);
      if (!pending) {
        pending = readBotTeamId(app);
        teamIdsByToken.set(token, pending);
        pending.catch(() => teamIdsByToken.delete(token));
      }
      return await pending;
    },
  };
}

async function readBotTeamId(
  app: Pick<BaseContext, "config">,
): Promise<string> {
  const result = await getSlackClient(app).auth.test();
  const teamId = result.team_id?.trim();
  if (!teamId) throw new Error("Slack auth.test did not return a team id");
  return teamId;
}
