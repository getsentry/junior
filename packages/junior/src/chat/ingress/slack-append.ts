import { saveSlackTimezone } from "@/chat/identities/sql";
import type { AppContext } from "@/app/context-types";
import {
  createSlackSource,
  exactDestinationKey,
} from "@sentry/junior-plugin-api";
import { Message } from "chat";
import { createSlackActor, type SlackActor } from "@/chat/actor";
import { resolveDestinationVisibility } from "@/threads/destination-visibility";
import { assertThreadTakesDestination } from "@/threads/destination-rule";
import { ownsWholeChannel } from "@/threads/sql/bindings";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { resolveSlackChannelFacts } from "@/chat/slack/channel-facts";
import { stripLeadingBotMention } from "@/chat/slack/message/addressing";
import { saveSlackActorAvatar } from "@/chat/slack/avatar";
import { readSlackRawMessageContext } from "@/chat/slack-format/message-context";
import { threadVisibilityFromSlackChannelType } from "@/chat/slack-format/channel-context";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack-format/message/content";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { lookupSlackUser, saveSlackUserNames } from "@/chat/slack/user";
import { slackMentionedUserIds } from "@/chat/slack-format/mention";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import {
  parseSlackMetadata,
  type SlackMessageRoute,
} from "@/chat/slack/message/metadata";
import type { VisibleMessage } from "@/turn-steps/input-message";
import type { SlackFile } from "@/turn-steps/input-payload";
import type { InboxItemChangeRecord } from "@/threads/inbox-item-change";
import { bindMessageInboxItemChange } from "@/chat/runtime/message-inbox-item-change";
import { toThreadMessage } from "@/chat/runtime/thread-message";
import {
  bindMessageActorIdentity,
  bindMessageAuthorIdentityId,
  markMessageAuthorTrusted,
} from "@/chat/identities/message-actor";
import {
  appendInput,
  appendInputs,
  type InputFacts,
} from "@/turn-steps/ingress";
import { toVisibleMessage } from "@/turn-steps/visible-message";

interface SlackInputContext {
  slackBotUserId?: string | undefined;
  slackReceipt?: true;
}

async function slackFacts(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: InboundMessage,
  context: SlackInputContext,
): Promise<InputFacts> {
  const { destination } = message;
  const { authorId, metadata } = message.input;
  if (destination?.platform !== "slack" || !authorId) {
    throw new Error("Slack input requires a Slack Destination and an author");
  }
  assertThreadTakesDestination(
    await app.stores.threads.get({
      threadId: message.threadId,
    }),
    destination,
  );
  const saved = parseSlackMetadata(metadata);
  if (!saved) throw new Error("Slack input has invalid metadata");
  const slackMessage = Message.fromJSON(saved.message);
  const text = slackInputText(slackMessage, {
    ...context,
    botUserName: app.config.bot.slackUserName,
  });
  const raw = readSlackRawMessageContext(saved.message);
  const inCodeChannel = await ownsWholeChannel(app.sql, {
    provider: "slack",
    providerDestinationId: destination.channelId,
    providerTenantId: destination.teamId,
    threadId: message.threadId,
  });
  const repliedTs =
    raw?.threadTs !== raw?.messageTs ? raw?.threadTs : undefined;
  const threadTs = inCodeChannel
    ? repliedTs
    : (raw?.threadTs ?? raw?.messageTs);
  const channelFacts = await resolveSlackChannelFacts(
    app,
    slackMessage,
    destination.channelId,
  );
  const visibility = threadVisibilityFromSlackChannelType(
    channelFacts.channelType,
  );
  const source = createSlackSource({
    channelId: destination.channelId,
    messageTs: raw?.messageTs,
    teamId: destination.teamId,
    threadTs,
    visibility:
      (await resolveDestinationVisibility(app, {
        destination,
        visibility,
      })) ?? "private",
  });
  const slackThreadDestination = {
    ...destination,
    ...(threadTs ? { threadTs } : undefined),
  };
  const actor = await slackActor(app, destination.teamId, authorId);
  await saveSlackUserNames(
    app,
    destination.teamId,
    slackMentionedUserIds(text),
  );

  return {
    actor,
    actorIdentityId: message.input.authorIdentityId,
    ...(slackMessage.author.isBot === true ? { authorIsBot: true } : undefined),
    destination: slackThreadDestination,
    destinationKey: exactDestinationKey(slackThreadDestination),
    slackChannel: {
      ...(channelFacts.name ? { name: channelFacts.name } : undefined),
      ...(visibility ? { visibility } : undefined),
      ...(channelFacts.channelType
        ? { channelType: channelFacts.channelType }
        : undefined),
      ...(channelFacts.topic ? { topic: channelFacts.topic } : undefined),
      ...(channelFacts.description
        ? { description: channelFacts.description }
        : undefined),
      ...(context.slackBotUserId
        ? { botUserId: context.slackBotUserId }
        : undefined),
    },
    ...((saved.route === "mention" || context.slackReceipt) &&
    !slackMessage.author.isMe &&
    raw?.messageTs
      ? { slackReceipt: true }
      : undefined),
    ...(slackMessage.attachments.length
      ? { slackFiles: slackMessage.attachments.map(slackFile) }
      : undefined),
    ...(saved.sealedActionToken
      ? { slackActionToken: saved.sealedActionToken }
      : undefined),
    visibleMessage: slackVisibleMessage(slackMessage, {
      actor,
      authorIdentityId: message.input.authorIdentityId,
      explicitMention: isExplicitSlackMention(saved.route, slackMessage),
      reviewItemChange: message.input.reviewItemChange,
      text,
      trusted: saved.authorTrusted === true,
    }),
    source,
    text,
  };
}

function slackFile({
  type,
  url,
  name,
  mimeType,
  size,
  width,
  height,
  fetchMetadata,
}: Message["attachments"][number]): SlackFile {
  return {
    type,
    ...(url ? { url } : undefined),
    ...(name ? { name } : undefined),
    ...(mimeType ? { mimeType } : undefined),
    ...(size !== undefined ? { size } : undefined),
    ...(width !== undefined ? { width } : undefined),
    ...(height !== undefined ? { height } : undefined),
    ...(fetchMetadata ? { fetchMetadata } : undefined),
  };
}

function slackInputText(
  message: Message,
  { botUserName, slackBotUserId }: SlackInputContext & { botUserName: string },
): string {
  const content = parseContent(message);
  return replaceTopLevelText(
    content,
    stripLeadingBotMention(stripLeadingSteeringOverride(content.topLevelText), {
      botUserId: slackBotUserId,
      botUserName,
      stripLeadingSlackMentionToken: Boolean(message.isMention),
    }),
  );
}

async function slackActor(
  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,
  teamId: string,
  userId: string,
): Promise<SlackActor> {
  const profile = await lookupSlackUser(app, teamId, userId);
  const actor = createSlackActor(teamId, userId, profile);
  if (profile) {
    await resolveActorIdentityId(
      app,
      app.sql,
      createSlackActor(teamId, userId, {
        fullName: profile.fullName,
        userName: profile.userName,
      }),
    );
    if (profile.timezone) {
      await saveSlackTimezone(
        app.sql.db(),
        { teamId, userId },
        profile.timezone,
      );
    }
    await saveSlackActorAvatar(app, actor);
  }
  return actor;
}

function isExplicitSlackMention(
  route: SlackMessageRoute,
  message: Message,
): boolean {
  return route === "mention" || Boolean(message.isMention);
}

function slackVisibleMessage(
  message: Message,
  args: {
    actor: SlackActor;
    authorIdentityId: string | undefined;
    explicitMention: boolean;
    reviewItemChange: InboxItemChangeRecord | undefined;
    text: string;
    trusted: boolean;
  },
): VisibleMessage {
  bindMessageActorIdentity(message, args.actor);
  bindMessageAuthorIdentityId(message, args.authorIdentityId);
  if (args.trusted) {
    markMessageAuthorTrusted(message);
  }
  bindMessageInboxItemChange(message, args.reviewItemChange);
  return toVisibleMessage(
    toThreadMessage({
      entry: message,
      explicitMention: args.explicitMention,
      text: args.text,
    }),
  );
}

type SlackAppendApp = Parameters<typeof appendInput>[0] &
  Parameters<typeof slackFacts>[0];

export async function appendSlackMessage(
  app: SlackAppendApp,
  message: InboundMessage,
  context: SlackInputContext,
): Promise<void> {
  await appendInput(app, message, await slackFacts(app, message, context));
}

export async function appendSlackMessages(
  app: SlackAppendApp,
  messages: readonly InboundMessage[],
  context: SlackInputContext,
): Promise<void> {
  const inputs: { message: InboundMessage; facts: InputFacts }[] = [];
  for (const message of messages) {
    // oxlint-disable-next-line no-await-in-loop -- Read facts in arrival order.
    const facts = await slackFacts(app, message, context);
    inputs.push({ message, facts });
  }
  await appendInputs(app, inputs);
}
