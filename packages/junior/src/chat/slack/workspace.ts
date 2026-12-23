import type { SlackAdapter } from "@chat-adapter/slack";
import type { BaseContext } from "@/base-context";
import type { SlackWorkspace } from "@/chat/slack-workspace";
import { getSlackClient } from "@/chat/slack/client";
import {
  openSlackDirectMessage,
  // ast-grep-ignore: no-raw-slack-turn-post -- DM from a feature, not Turn output
  postSlackMessage,
} from "@/chat/slack/outbound";
import { slackChannelTarget } from "@/chat/slack/channel-audience";
import { isSlackDndActive } from "@/chat/slack/dnd";
import { isSlackUserActive } from "@/chat/slack/presence";
import { checkSlackChannelReadAccess } from "@/chat/slack/tool-support/channel-access";
import type { ThreadsContext } from "@/threads/context";
import {
  lookupActiveSlackWorkspaceMember,
  lookupSlackUserByEmail,
  lookupSlackUserProfile,
  searchSlackUsers,
} from "@/chat/slack/users";

export function createSlackWorkspace(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> & { slackAdapter: () => SlackAdapter },
): SlackWorkspace {
  const teamIdsByToken = new Map<string, Promise<string>>();
  return {
    botUserId: () => app.slackAdapter().botUserId,
    channelTarget: async (channel) => await slackChannelTarget(app, channel),
    checkChannelReadAccess: async ({ channelId, teamId }) =>
      await checkSlackChannelReadAccess(app, {
        currentChannelIds: [],
        targetChannelId: channelId,
        teamId,
      }),
    findActiveMember: async (userId, teamId, signal) =>
      await lookupActiveSlackWorkspaceMember(app, userId, teamId, signal),
    findUserByEmail: async (email) => await lookupSlackUserByEmail(app, email),
    isDndActive: async (userId, nowMs, signal) =>
      await isSlackDndActive(app, userId, nowMs, signal),
    isUserActive: async (userId) => await isSlackUserActive(app, userId),
    openDirectMessage: async (userId) =>
      await openSlackDirectMessage(app, userId),
    readUser: async (userId, signal) =>
      await lookupSlackUserProfile(app, userId, signal),
    searchUsers: async (options) => await searchSlackUsers(app, options),
    async sendDirectMessage({ text, userId }) {
      // ast-grep-ignore: no-raw-slack-turn-post -- DM from a feature, not Turn output
      await postSlackMessage(app, {
        channelId: await openSlackDirectMessage(app, userId),
        text,
      });
    },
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
