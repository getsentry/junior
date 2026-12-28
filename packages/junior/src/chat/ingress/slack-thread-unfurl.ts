import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { KnownBlock } from "@slack/types";
import type { User } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import * as z from "zod";
import { readThreadAccessFromSql } from "@/threads/access";
import { createSlackActor } from "@/chat/actor";
import { getThreadIdByProviderThread } from "@/threads/sql/bindings";
import type { Thread } from "@/threads/store";
import { parseDashboardThreadLink } from "@/chat/dashboard-link";
import { isSlackWorkspaceMember } from "@/chat/ingress/workspace-membership";
import { withSpan } from "@/chat/logging";
import { readActorIdentity } from "@/chat/identities/viewer";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import {
  alreadyContinuesInSlackMessage,
  BUSY,
  continueThreadInSlack,
} from "@/chat/slack/continue-in-slack";
import { isMovableToSlack } from "@/threads/kind-behavior";
import {
  parseSlackChannelId,
  parseSlackTeamId,
  parseSlackUserId,
  slackChannelIdSchema,
  slackTeamIdSchema,
  slackUserIdSchema,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack-format/ids";
import {
  escapeSlackMrkdwnText,
  formatSlackLink,
} from "@/chat/slack-format/mrkdwn";
import {
  postSlackEphemeralMessage,
  unfurlSlackLinks,
} from "@/chat/slack/outbound";
import { slackMessageTsSchema } from "@/chat/slack-format/timestamp";
import { checkSlackChannelReadAccess } from "@/chat/slack/tool-support/channel-access";
import { deferThreadMove } from "@/chat/slack/deferred-thread-move";
import { mapBounded } from "@/fan-out";
import { resolveSlackActingUser } from "./slack-acting-user";
import type {
  SlackChannelScope,
  SlackInteractivePayload,
} from "./slack-payload";
import { readLegacyThreadKeys } from "@/chat/state/legacy-thread-keys";

export const SLACK_CONTINUE_HERE_ACTION_ID = "junior_continue_here";

const MAX_LINKS = 5;
const MAX_SUMMARY_CHARS = 300;

const linkSharedEventSchema = z.object({
  channel: z.string(),
  links: z.array(z.object({ url: z.string() })),
  message_ts: z.string(),
  source: z.string().optional(),
  thread_ts: slackMessageTsSchema.optional(),
  unfurl_id: z.string().min(1).optional(),
});

const continueHereValueSchema = z.object({
  threadId: z.string().min(1),
  messageTs: slackMessageTsSchema,
  threadTs: slackMessageTsSchema,
  url: z.string().min(1),
});

type ContinueHereValue = z.output<typeof continueHereValueSchema>;

function parseContinueHereValue(
  raw: string | undefined,
): ContinueHereValue | undefined {
  try {
    return continueHereValueSchema.parse(
      readLegacyThreadKeys(JSON.parse(raw ?? "")),
    );
  } catch {
    return undefined;
  }
}

async function previewBlocks(args: {
  conversation: Thread;
  footer?: KnownBlock;
  url: string;
}): Promise<KnownBlock[]> {
  const title = args.conversation.title ?? "Untitled conversation";
  const summary = args.conversation.summary?.trim();
  const shortSummary =
    summary && summary.length > MAX_SUMMARY_CHARS
      ? `${summary.slice(0, MAX_SUMMARY_CHARS - 1)}…`
      : summary;
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: [
          `*${formatSlackLink(args.url, title)}*`,
          ...(shortSummary ? [escapeSlackMrkdwnText(shortSummary)] : []),
        ].join("\n"),
      },
    },
    ...(args.footer ? [args.footer] : []),
  ];
}

function continueHereButton(value: ContinueHereValue): KnownBlock {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: SLACK_CONTINUE_HERE_ACTION_ID,
        text: { type: "plain_text", text: "Continue here" },
        value: JSON.stringify(value),
      },
    ],
  };
}

async function readPublicThread(
  app: Pick<AppContext, "sql" | "stores">,
  threadId: string,
): Promise<Thread | undefined> {
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread || thread.parentThreadId) return undefined;
  const access = (await readThreadAccessFromSql(app.sql.db(), [threadId])).get(
    threadId,
  );
  return access?.visibility === "public" ? thread : undefined;
}

async function canReceiveThread(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  teamId: SlackTeamId,
  channelId: SlackChannelId,
  threadTs: string,
): Promise<boolean> {
  const bound = await getThreadIdByProviderThread(app.sql, {
    provider: "slack",
    providerDestinationId: channelId,
    providerTenantId: teamId,
    providerThreadId: threadTs,
  });
  return !bound && (await isPublicChannel(app, teamId, channelId));
}

async function isPublicChannel(
  app: Pick<AppContext, "config" | "stores">,
  teamId: SlackTeamId,
  channelId: SlackChannelId,
): Promise<boolean> {
  const access = await checkSlackChannelReadAccess(app, {
    currentChannelIds: [],
    targetChannelId: channelId,
    teamId,
  });
  return access.allowed && access.isPublic === true;
}

export async function unfurlDashboardThreadLinks(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: {
    event: unknown;
    channelScope: SlackChannelScope;
    state: StateAdapter;
    teamId: string | undefined;
  },
): Promise<void> {
  const parsed = linkSharedEventSchema.safeParse(args.event);
  const teamId = parseSlackTeamId(args.teamId);
  if (
    !parsed.success ||
    !teamId ||
    parsed.data.source === "composer" ||
    args.channelScope === "external" ||
    !(await isSlackWorkspaceMember(app, args.event, args.state))
  ) {
    return;
  }
  const event = parsed.data;
  const channelId = parseSlackChannelId(event.channel);
  const messageTs = slackMessageTsSchema.safeParse(event.message_ts);
  if (!channelId || !messageTs.success) return;
  const threadTs = event.thread_ts ?? messageTs.data;

  const unfurls: Record<string, { blocks: KnownBlock[] }> = {};
  let canReceive: Promise<boolean> | undefined;
  const urls = [...new Set(event.links.map((link) => link.url))];
  const unfurlLink = async (url: string): Promise<void> => {
    const threadId = parseDashboardThreadLink(app, url);
    const thread = threadId ? await readPublicThread(app, threadId) : undefined;
    if (!thread) return;
    const movable =
      isMovableToSlack(thread) &&
      (await (canReceive ??= canReceiveThread(
        app,
        teamId,
        channelId,
        threadTs,
      )));
    unfurls[url] = {
      blocks: await previewBlocks({
        conversation: thread,
        url,
        ...(movable
          ? {
              footer: continueHereButton({
                threadId: thread.threadId,
                messageTs: messageTs.data,
                threadTs,
                url,
              }),
            }
          : undefined),
      }),
    };
  };
  await mapBounded(urls.slice(0, MAX_LINKS), unfurlLink);
  if (Object.keys(unfurls).length === 0) return;
  await unfurlSlackLinks(app, {
    channelId,
    messageTs: messageTs.data,
    ...(event.unfurl_id ? { unfurlId: event.unfurl_id } : undefined),
    unfurls,
  });
}

const continueHereClickSchema = continueHereValueSchema.extend({
  channelId: slackChannelIdSchema,
  slackUserId: slackUserIdSchema,
  teamId: slackTeamIdSchema,
});

type ContinueHereClick = z.output<typeof continueHereClickSchema>;

function tellClicker(
  app: Pick<AppContext, "config">,
  click: Pick<ContinueHereClick, "channelId" | "messageTs" | "threadTs">,
  userId: string,
  text: string,
) {
  return postSlackEphemeralMessage(app, {
    channelId: click.channelId,
    text,
    ...(click.threadTs !== click.messageTs
      ? { threadTs: click.threadTs }
      : undefined),
    userId,
  });
}

async function showContinuesIn(
  app: Pick<AppContext, "config">,
  thread: Thread,
  click: ContinueHereClick,
  locationUrl: string | undefined,
): Promise<void> {
  await unfurlSlackLinks(app, {
    channelId: click.channelId,
    messageTs: click.messageTs,
    unfurls: {
      [click.url]: {
        blocks: await previewBlocks({
          conversation: thread,
          footer: {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: locationUrl
                  ? `Continues in ${formatSlackLink(locationUrl, "this thread")}.`
                  : "Continues in this thread.",
              },
            ],
          },
          url: click.url,
        }),
      },
    },
  });
}

async function continueHere(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  click: ContinueHereClick,
  user: User,
  deferred: boolean,
): Promise<void> {
  const tell = (text: string) =>
    tellClicker(app, click, click.slackUserId, text);
  /* oxlint-disable no-await-in-loop -- Try again only after the attempt before. */
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const thread = await app.stores.threads.get({
      threadId: click.threadId,
    });
    const access = thread
      ? (
          await readThreadAccessFromSql(app.sql.db(), [click.threadId], user)
        ).get(click.threadId)
      : undefined;
    if (!thread || access?.visibility !== "public") {
      await tell("Only public conversations can move here.");
      return;
    }
    if (!isMovableToSlack(thread)) {
      await tell(
        thread.location
          ? await alreadyContinuesInSlackMessage(app, thread)
          : "This conversation can no longer move to Slack.",
      );
      return;
    }
    const result = await continueThreadInSlack(app, {
      actorName: user.displayName ?? user.email,
      channel: { channelId: click.channelId, teamId: click.teamId },
      conversation: thread,
      threadTs: click.threadTs,
    });
    if (result.status === "refused") {
      await tell(result.message);
      return;
    }
    if (result.status === "moved") {
      await showContinuesIn(app, thread, click, result.locationUrl);
      return;
    }
    const waiting = await deferThreadMove(app, {
      threadId: click.threadId,
      move: click,
    });
    if (waiting.status === "idle") continue;
    if (deferred && waiting.move === click) return;
    const first = continueHereClickSchema.safeParse(waiting.move).data;
    await tell(
      first?.channelId === click.channelId && first.threadTs === click.threadTs
        ? "This conversation moves here when the current reply finishes."
        : "This conversation moves to another thread when the current reply finishes.",
    );
    return;
  }
  /* oxlint-enable no-await-in-loop */
  await tell(BUSY);
}

export async function handleSlackContinueHereClick(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    botName: string;
    isAuthorAllowed: (userId: string) => Promise<boolean>;
    payload: SlackInteractivePayload;
    state: StateAdapter;
    value: string | undefined;
  },
): Promise<void> {
  const target = parseContinueHereValue(args.value);
  const channelId = parseSlackChannelId(args.payload.channel?.id);
  if (!target || !channelId) {
    throw new Error("Slack Continue here payload is incomplete");
  }
  const actor = await resolveSlackActingUser(app, {
    botName: args.botName,
    isAuthorAllowed: args.isAuthorAllowed,
    payload: args.payload,
    state: args.state,
    tell: (userId, text) =>
      tellClicker(app, { ...target, channelId }, userId, text),
  });
  if (!actor) return;
  const slackUserId = parseSlackUserId(actor.slackUserId);
  if (!slackUserId) throw new Error("Slack Continue here user is invalid");
  await continueHere(
    app,
    { ...target, channelId, slackUserId, teamId: actor.teamId },
    actor.user,
    false,
  );
}

export async function continueDeferredSlackClick(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  value: unknown,
  getSlackAdapter: (() => SlackAdapter) | undefined,
): Promise<void> {
  const click = continueHereClickSchema.parse(value);
  const task = async () => {
    const user = (
      await readActorIdentity(
        app,
        createSlackActor(click.teamId, click.slackUserId, undefined),
      )
    )?.user;
    if (!user) throw new Error("Slack Continue here clicker is unknown");
    await continueHere(app, click, user, true);
  };
  await withSpan(
    "chat.slack_continue_here_deferred",
    "chat.slack_continue_here_deferred",
    { threadId: click.threadId },
    () =>
      getSlackAdapter
        ? runWithSlackInstallation(app, {
            adapter: getSlackAdapter(),
            installation: { teamId: click.teamId },
            task,
          })
        : task(),
  );
}
