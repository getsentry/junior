import {
  eventMatchFieldsSchema,
  type Event,
  type EventInput,
} from "@sentry/junior-plugin-api";
import type { EventAutomation } from "@/db/event-automation";
import type { EventRegistrationInput } from "@/chat/events/catalog";
import type { SlackBotId } from "@/chat/slack-format/ids";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export const SLACK_EVENT_NAMESPACE = "slack";

const SLACK_CURRENT_CHANNEL_IDENTIFIER = "current_channel";

const CHANNEL_RESOURCE_TYPE = "channel";
const MESSAGE_POSTED_EVENT = "message.posted";
const CHANNEL_ID_PATTERN = /^[CG][A-Z0-9]{2,}$/;
const CHANNEL_LOCATION = "channel";
const SLACK_THREAD_LOCATION = "thread";

const CHANNEL_MESSAGE_MATCH_FIELDS = eventMatchFieldsSchema.parse({
  channelId: {
    kind: "string",
    description:
      "Slack channel ID of the message. It is always the channel where the automation posts.",
    events: [MESSAGE_POSTED_EVENT],
  },
  userId: {
    kind: "string",
    description:
      "Slack user ID of the message author, or the bot ID (B…) of a bot post that has no user, such as an app integration. Required to run on bot posts.",
  },
  location: {
    kind: "string",
    enum: [CHANNEL_LOCATION, SLACK_THREAD_LOCATION],
    description:
      "channel for a top-level message, thread for a thread reply. Leave out for top-level only; thread replies run only when this names thread.",
  },
});

export function slackChannelMessageEvents(): EventRegistrationInput {
  return {
    resourceTypes: [
      {
        type: CHANNEL_RESOURCE_TYPE,
        identifier: {
          format: `"${SLACK_CURRENT_CHANNEL_IDENTIFIER}" for the channel where the automation is created`,
          pattern: String.raw`^(?:current_channel|[CG][A-Z0-9]{2,})$`,
        },
        supportedEvents: [MESSAGE_POSTED_EVENT],
        suggestedEvents: [],
        matchFields: CHANNEL_MESSAGE_MATCH_FIELDS,
      },
    ],
    events: {
      [MESSAGE_POSTED_EVENT]: {
        reach: { anyOf: ["channelId"] },
        guidance:
          "A person or bot posted a new message in this channel. A bot post runs the automation only when match names the bot in user_id, by its user ID or, for a post with no user, its bot ID. A thread reply runs it only when match.location names thread. A reply goes in the message's Slack thread. If the instructions do not apply to this message, end with no action.",
      },
    },
    limits: {
      [CHANNEL_RESOURCE_TYPE]: {
        watch: false,
        watchUnavailableMessage:
          "Slack channel messages can trigger only an event automation in that channel. Use createAutomation with an event trigger.",
      },
    },
  };
}

export function slackChannelMessageTrigger<
  T extends {
    identifier?: string | null | undefined;
    match?: EventAutomation["trigger"]["match"] | undefined;
    namespace: string;
  },
>(trigger: T, channelId: string): T {
  if (trigger.namespace !== SLACK_EVENT_NAMESPACE) return trigger;
  if (
    trigger.identifier != null ||
    trigger.match?.["channelId"] !== undefined
  ) {
    return trigger;
  }
  return { ...trigger, match: { ...trigger.match, channelId } };
}

export function requireSlackChannelMessageScope(
  automation: EventAutomation,
): EventAutomation {
  if (automation.trigger.namespace !== SLACK_EVENT_NAMESPACE) return automation;
  const channelId = automation.destination.channelId;
  if (!CHANNEL_ID_PATTERN.test(channelId)) {
    throw new ToolInputError(
      "A Slack channel-message automation works only in a channel, not in a DM. Create it from the Slack channel to watch.",
    );
  }
  const { identifier, match } = automation.trigger;
  const named =
    identifier === undefined
      ? match?.["channelId"]
      : identifier === SLACK_CURRENT_CHANNEL_IDENTIFIER
        ? channelId
        : identifier;
  if (named !== channelId) {
    throw new ToolInputError(
      "A Slack channel-message automation can watch only the channel where it posts. Leave out the channel_id filter, or create the automation in the channel to watch.",
    );
  }
  return {
    ...automation,
    credentialMode: "system",
    trigger: {
      ...automation.trigger,
      ...(identifier === undefined ? undefined : { identifier: channelId }),
    },
  };
}

export type SlackChannelMessageAuthor =
  | { kind: "user"; userId: string }
  | { kind: "bot"; botId: SlackBotId };

export function slackChannelMessageEvent(input: {
  author: SlackChannelMessageAuthor;
  botId?: string | undefined;
  channelId: string;
  subtype?: string | undefined;
  text?: string | undefined;
  threadTs?: string | undefined;
  ts: string;
}): EventInput | undefined {
  const { author } = input;
  if (author.kind === "user" && author.userId === "USLACKBOT") return undefined;
  if (!CHANNEL_ID_PATTERN.test(input.channelId)) return undefined;
  const postedByBot =
    author.kind === "bot" ||
    Boolean(input.botId || input.subtype === "bot_message");
  const userId = author.kind === "bot" ? author.botId : author.userId;
  const threadTs =
    input.threadTs && input.threadTs !== input.ts ? input.threadTs : undefined;
  return {
    eventKey: `${input.channelId}:${input.ts}`,
    eventType: MESSAGE_POSTED_EVENT,
    identifier: input.channelId,
    occurredAtMs: Math.floor(Number(input.ts) * 1000),
    trustedSummary: `${postedByBot ? "The bot " : ""}${author.kind === "bot" ? author.botId : `<@${author.userId}>`} posted a new ${threadTs ? `thread reply under message ${threadTs}` : "message"} in <#${input.channelId}>.`,
    data: {
      channelId: input.channelId,
      location: threadTs ? SLACK_THREAD_LOCATION : CHANNEL_LOCATION,
      messageTs: input.ts,
      ...(threadTs ? { threadTs } : undefined),
      userId,
      ...(postedByBot ? { postedByBot: true } : undefined),
    },
    ...(input.text?.trim() ? { untrustedText: input.text } : undefined),
  };
}

export function slackChannelMessageRunsAutomation(
  event: Event,
  automation: EventAutomation,
): boolean {
  if (event.namespace !== SLACK_EVENT_NAMESPACE) return true;
  if (event.data?.["channelId"] !== automation.destination.channelId)
    return false;
  if (
    event.data?.["location"] === SLACK_THREAD_LOCATION &&
    ![automation.trigger.match?.["location"]]
      .flat()
      .includes(SLACK_THREAD_LOCATION)
  ) {
    return false;
  }
  if (event.data?.["postedByBot"] !== true) return true;
  return automation.trigger.match?.["userId"] !== undefined;
}

export function slackChannelMessageReplyThreadTs(
  event: Event,
): string | undefined {
  if (event.namespace !== SLACK_EVENT_NAMESPACE) return undefined;
  const messageTs = event.data?.["threadTs"] ?? event.data?.["messageTs"];
  return typeof messageTs === "string" ? messageTs : undefined;
}
