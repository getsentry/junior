import type { AppContext } from "@/app/context-types";
import { and, eq } from "drizzle-orm";
import type { ThreadAccess } from "@/threads/access";
import type { Thread } from "@/threads/store";
import {
  claimProviderThread,
  getThreadIdByProviderThread,
} from "@/threads/sql/bindings";
import { setFirstThreadLocation } from "@/threads/sql/location";
import { withThreadMutationLock } from "@/threads/sql/store";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import {
  parseSlackChannelId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack/ids";
import { escapeSlackMrkdwnText, formatSlackLink } from "@/chat/slack/mrkdwn";
import {
  deleteSlackMessage,
  getSlackMessagePermalink,
  // ast-grep-ignore: no-raw-slack-turn-post -- first message of a dashboard Conversation that moves to Slack
  postSlackMessage,
} from "@/chat/slack/outbound";
import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";
import {
  checkSlackChannelReadAccess,
  joinPublicChannelForRead,
} from "@/chat/slack/tool-support/channel-access";
import { compat__coreTurnOpen } from "@/chat/task-execution/compat__core-exclusion";
import { moveIdleThreadDestination } from "@/chat/task-execution/store";
import { juniorDestinations } from "@/db/schema";

export const BUSY = "Wait for the current reply to finish, then try again.";
const SLACK_THREAD_TAKEN = "This Slack thread already has a conversation.";
const MOVED_ELSEWHERE = new Error("Conversation already has a Location");

export interface ContinueInSlackChannel {
  channelId: SlackChannelId;
  channelName?: string;
  teamId: SlackTeamId;
}

export type ContinueInSlackResult =
  | {
      channelName?: string;
      locationUrl?: string;
      status: "moved";
    }
  | { message: string; status: "refused" }
  | { status: "busy" };

export function isMovableToSlack(
  conversation: Pick<
    Thread,
    "conversationId" | "location" | "parentConversationId"
  >,
): boolean {
  return (
    conversation.conversationId.startsWith("local:web:") &&
    !conversation.location &&
    !conversation.parentConversationId
  );
}

export function canContinueInSlack(
  conversation: Pick<
    Thread,
    "conversationId" | "location" | "parentConversationId"
  >,
  access: Pick<ThreadAccess, "isParticipant" | "visibility"> | undefined,
): boolean {
  return (
    access?.isParticipant === true &&
    access.visibility === "public" &&
    isMovableToSlack(conversation)
  );
}

async function movedMessageText(
  app: Pick<AppContext, "config">,
  conversation: Thread,
  actorName: string,
): Promise<string> {
  const title = conversation.title ?? "Untitled conversation";
  const url = getDashboardThreadLink(app, conversation.conversationId);
  return [
    `*${url ? formatSlackLink(url, title) : escapeSlackMrkdwnText(title)}*`,
    ...(conversation.summary
      ? [`> ${escapeSlackMrkdwnText(conversation.summary)}`]
      : []),
    `${escapeSlackMrkdwnText(actorName)} moved this conversation here from the dashboard. Mention me in this thread to continue.`,
  ].join("\n");
}

async function postMovedMessage(
  app: Pick<AppContext, "config" | "stores">,
  channel: ContinueInSlackChannel,
  text: string,
  threadTs: SlackMessageTs | undefined,
): Promise<
  | { channelName?: string; permalink?: string; ts: SlackMessageTs }
  | { refused: string }
> {
  const access = await checkSlackChannelReadAccess(app, {
    currentChannelIds: [],
    targetChannelId: channel.channelId,
    teamId: channel.teamId,
  });
  if (!access.allowed) {
    return {
      refused:
        access.reason === "private"
          ? "Only a public channel can be chosen."
          : access.error,
    };
  }
  const channelName = access.channelName ?? channel.channelName;
  if (access.isMember !== true) {
    const joined = await joinPublicChannelForRead(app, {
      targetChannelId: channel.channelId,
      ...(channelName ? { channelName } : undefined),
    });
    if (!joined.ok) return { refused: joined.error };
  }
  // ast-grep-ignore: no-raw-slack-turn-post -- first message of a dashboard Conversation that moves to Slack
  const posted = await postSlackMessage(app, {
    channelId: channel.channelId,
    includePermalink: true,
    text,
    ...(threadTs ? { threadTs } : undefined),
  });
  return {
    ...(channelName ? { channelName } : undefined),
    ...(posted.permalink ? { permalink: posted.permalink } : undefined),
    ts: posted.ts,
  };
}

async function readChannelLocationId(
  app: Pick<AppContext, "sql">,
  channel: ContinueInSlackChannel,
): Promise<string> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorDestinations.id })
    .from(juniorDestinations)
    .where(
      and(
        eq(juniorDestinations.provider, "slack"),
        eq(juniorDestinations.providerTenantId, channel.teamId),
        eq(juniorDestinations.providerDestinationId, channel.channelId),
      ),
    );
  if (!row) throw new Error("Slack channel Location was not stored");
  return row.id;
}

export async function alreadyContinuesInSlackMessage(
  app: Pick<AppContext, "config">,
  conversation: Pick<Thread, "channelName" | "location">,
): Promise<string> {
  const { location } = conversation;
  const channelId =
    location?.provider === "slack"
      ? parseSlackChannelId(location.channelId)
      : undefined;
  const threadTs = parseSlackMessageTs(
    location?.provider === "slack" ? location.threadTs : undefined,
  );
  const url =
    channelId && threadTs
      ? await getSlackMessagePermalink(app, { channelId, messageTs: threadTs })
      : undefined;
  const place = conversation.channelName
    ? `#${conversation.channelName}`
    : "Slack";
  return url
    ? `This conversation already continues in ${place}: ${url}`
    : `This conversation already continues in ${place}.`;
}

export async function continueThreadInSlack(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    actorName: string;
    channel: ContinueInSlackChannel;
    conversation: Thread;
    threadTs?: SlackMessageTs;
  },
): Promise<ContinueInSlackResult> {
  const { channel, conversation } = args;
  const conversationId = conversation.conversationId;
  if (
    conversation.execution.status === "running" ||
    conversation.execution.status === "paused" ||
    (await compat__coreTurnOpen(app, conversationId))
  ) {
    return { status: "busy" };
  }
  const executor = app.sql;
  const binding = (threadTs: string) => ({
    provider: "slack",
    providerDestinationId: channel.channelId,
    providerTenantId: channel.teamId,
    providerConversationId: threadTs,
  });
  if (
    args.threadTs &&
    (await getThreadIdByProviderThread(executor, binding(args.threadTs)))
  ) {
    return { message: SLACK_THREAD_TAKEN, status: "refused" };
  }

  const posted = await postMovedMessage(
    app,
    channel,
    await movedMessageText(app, conversation, args.actorName),
    args.threadTs,
  );
  if ("refused" in posted) {
    return { message: posted.refused, status: "refused" };
  }
  const threadTs = args.threadTs ?? posted.ts;
  const destination = {
    platform: "slack" as const,
    teamId: channel.teamId,
    channelId: channel.channelId,
  };
  await app.stores.conversations.recordDestinationVisibility({
    destination,
    ...(posted.channelName ? { channelName: posted.channelName } : undefined),
    visibility: "public",
  });
  const locationId = await readChannelLocationId(app, channel);

  let slackThreadTaken = false;
  let coreTurnOpen = false;
  const moved = await moveIdleThreadDestination({
    state: app.state,
    conversationId,
    destination,
    move: async () => {
      try {
        return await withThreadMutationLock(
          executor,
          conversationId,
          async () => {
            if (await compat__coreTurnOpen(app, conversationId)) {
              coreTurnOpen = true;
              return false;
            }
            if (
              !(await claimProviderThread(executor, {
                conversationId,
                ...binding(threadTs),
              }))
            ) {
              slackThreadTaken = true;
              return false;
            }
            const stored = await setFirstThreadLocation(executor, {
              ...(posted.channelName
                ? { channelName: posted.channelName }
                : undefined),
              conversationId,
              location: {
                id: locationId,
                provider: "slack",
                teamId: channel.teamId,
                channelId: channel.channelId,
                threadTs,
              },
            });
            if (!stored) throw MOVED_ELSEWHERE;
            return true;
          },
        );
      } catch (error) {
        if (error === MOVED_ELSEWHERE) return false;
        throw error;
      }
    },
  });
  if (moved !== "moved") {
    await deleteSlackMessage(app, {
      channelId: channel.channelId,
      timestamp: posted.ts,
    });
    if (moved === "busy" || coreTurnOpen) return { status: "busy" };
    const current = await app.stores.conversations.get({ conversationId });
    return {
      message: slackThreadTaken
        ? SLACK_THREAD_TAKEN
        : await alreadyContinuesInSlackMessage(app, current ?? conversation),
      status: "refused",
    };
  }
  await app.state.subscribe(`slack:${channel.channelId}:${threadTs}`);
  return {
    ...(posted.channelName ? { channelName: posted.channelName } : undefined),
    ...(posted.permalink ? { locationUrl: posted.permalink } : undefined),
    status: "moved",
  };
}
