import type { AppContext } from "@/app/context-types";
import pLimit from "p-limit";
import type {
  ObjectAnnotation,
  ObjectLinkFilter,
  User,
} from "@sentry/junior-plugin-api";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";
import { logWarn } from "@/chat/logging";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  getChannelMessage,
  getThreadInfo,
  isThreadMember,
  isPublicSlackChannel,
  type SlackChannelInfo,
} from "@/chat/slack/channel";
import { SlackActionError } from "@/chat/slack/client";
import { parseSlackTeamId, type SlackTeamId } from "@/chat/slack/ids";
import { renderSlackPlainText } from "@/chat/slack/message/content";
import { slackMentionedUserIds } from "@/chat/identities/slack-mention";
import { resolveSlackTeamDomain } from "@/chat/slack/team-domain";
import {
  parseSlackMessageReference,
  type SlackMessageReference,
} from "@/chat/slack/tool-support/slack-message-url";
import { lookupSlackUser, lookupSlackUserNames } from "@/chat/slack/user";
import { messageObjectCard } from "@/chat/object-cards/cards";

export const SLACK_MESSAGE_LINK_FILTER: ObjectLinkFilter = {
  host: "*.slack.com",
  pathPattern: "/archives/*/*",
};

const HIDDEN_ERRORS = new Set(["not_found", "not_in_channel", "missing_scope"]);

function isHiddenError(error: unknown): boolean {
  return error instanceof SlackActionError && HIDDEN_ERRORS.has(error.code);
}

function channelLabel(info: SlackChannelInfo): string {
  if (info.isIm) return "Direct message";
  if (info.isMpim) return "Group message";
  return info.name ? `#${info.name}` : "Slack channel";
}

async function readMessageCard(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  args: {
    reference: SlackMessageReference;
    slackUserId: string;
    teamId: SlackTeamId;
    url: URL;
  },
): Promise<ObjectAnnotation | undefined> {
  const { channelId, messageTs, threadTs } = args.reference;
  let info: SlackChannelInfo;
  try {
    info = await getThreadInfo(app, channelId);
  } catch (error) {
    if (isHiddenError(error)) return undefined;
    throw error;
  }
  const openToViewer =
    isPublicSlackChannel(info) &&
    (await lookupSlackUser(app, args.teamId, args.slackUserId))?.isGuest ===
      false;
  if (
    !openToViewer &&
    !(await isThreadMember(app, channelId, args.slackUserId))
  ) {
    return undefined;
  }

  let message: Awaited<ReturnType<typeof getChannelMessage>>;
  try {
    message = await getChannelMessage(app, { channelId, messageTs, threadTs });
    if (!message) return undefined;
  } catch (error) {
    if (
      error instanceof SlackActionError &&
      error.apiError === "thread_not_found"
    ) {
      return undefined;
    }
    if (!isHiddenError(error)) throw error;
  }
  const userIds = [
    ...new Set([
      ...(message?.user ? [message.user] : []),
      ...slackMentionedUserIds(message?.text ?? ""),
    ]),
  ];
  const names = new Map(
    [...(await lookupSlackUserNames(app, args.teamId, userIds))].flatMap(
      ([id, name]) => {
        const label = name.fullName ?? name.userName;
        return label ? [[id, label] as const] : [];
      },
    ),
  );
  const author =
    (message?.user ? names.get(message.user) : undefined) ??
    message?.bot_profile?.name;
  return messageObjectCard({
    ...(author ? { author } : undefined),
    channel: channelLabel(info),
    key: `slack:${args.teamId}:${channelId}:${messageTs}`,
    sentAt: new Date(Number(messageTs) * 1000).toISOString(),
    ...(message?.text
      ? { text: renderSlackPlainText(message.text, names) }
      : undefined),
    url: args.url.href,
  });
}

export async function resolveSlackMessageLink(
  app: Pick<
    AppContext,
    "config" | "slackAdapter" | "slackTeamDomains" | "slackUsers" | "state"
  >,
  viewer: User,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const parsed = parseSlackMessageReference(url.href);
  if (!parsed.ok) return undefined;
  const limit = pLimit(FAN_OUT_CONCURRENCY);
  const workspaces = await Promise.all(
    viewer.identities.map(async (identity) => {
      const teamId = parseSlackTeamId(identity.providerTenantId);
      if (identity.provider !== "slack" || !teamId) return undefined;
      const run = <T>(task: () => Promise<T>) =>
        runWithSlackInstallation(app, {
          adapter: app.slackAdapter(),
          installation: { teamId },
          task,
        });
      try {
        const domain = await limit(() =>
          run(() => resolveSlackTeamDomain(app, teamId)),
        );
        return { domain, identity, run, teamId };
      } catch (error) {
        logWarn("object_link.slack_team.unavailable", {
          "app.slack.team_id": teamId,
          "exception.message":
            error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    }),
  );
  const workspace = workspaces.find(
    (candidate) =>
      candidate?.domain && url.hostname === `${candidate.domain}.slack.com`,
  );
  if (!workspace) return undefined;
  return await workspace.run(() =>
    readMessageCard(app, {
      reference: parsed.reference,
      slackUserId: workspace.identity.providerSubjectId,
      teamId: workspace.teamId,
      url,
    }),
  );
}
