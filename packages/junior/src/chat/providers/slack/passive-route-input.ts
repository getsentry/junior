import type {
  RouteInboundMessageContext,
  RouteMessage,
} from "@sentry/junior-plugin-api";
import type { Message } from "chat";
import { isEventThreadMessage } from "@/chat/events/actor";
import { getMessageActorIdentity } from "@/chat/services/message-actor-identity";
import { parseContent } from "@/chat/slack/message/content";
import { getMessageTimestamp } from "@/chat/slack/message/identity";
import type { ThreadMessage } from "@/chat/state/thread";
import { isHeldInputMessage } from "@/threads/held-input";

export interface SlackRouteAssistant {
  name: string;
  slackUserName: string;
  userId?: string | undefined;
}

interface SlackLine {
  authorId: string;
  authorName?: string | undefined;
  explicitMention: boolean;
  isAssistant: boolean;
  isBot: boolean;
  text: string;
  ts: number;
}

const ASSISTANT_AUTHOR_ID = "assistant";
const SLACK_MENTION_RE = /<@([A-Z0-9]+)(?:\|([^<>]*))?>/g;
const STEERING_PREFIX_RE = /^\s*!!\s*/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function leadingNameRe(assistant: SlackRouteAssistant): RegExp {
  const names = [...new Set([assistant.name, assistant.slackUserName])]
    .filter(Boolean)
    .map(escapeRegExp);
  return new RegExp(`^@?(?:${names.join("|")})(?=$|[\\s,:;!?.—–-])`, "i");
}

function toRouteMessage(
  line: SlackLine,
  assistant: SlackRouteAssistant,
  names: ReadonlyMap<string, string>,
): RouteMessage {
  const steering = STEERING_PREFIX_RE.test(line.text);
  const body = line.text.replace(STEERING_PREFIX_RE, "").trim();
  const mentioned = [...body.matchAll(SLACK_MENTION_RE)].map(
    (match) => match[1]!,
  );
  const addressesAssistant =
    !line.isAssistant &&
    (line.explicitMention ||
      steering ||
      (assistant.userId !== undefined &&
        mentioned.includes(assistant.userId)) ||
      leadingNameRe(assistant).test(body));
  return {
    authorId: line.authorId,
    ...(line.authorName ? { authorName: line.authorName } : undefined),
    isAssistant: line.isAssistant,
    isBot: line.isBot,
    addressesAssistant,
    mentionedAuthorIds: [
      ...new Set(mentioned.filter((id) => id !== assistant.userId)),
    ],
    text: body.replace(SLACK_MENTION_RE, (_, id: string, label?: string) => {
      const name =
        label ||
        names.get(id) ||
        (id === assistant.userId ? assistant.name : undefined);
      return `@${name ?? id}`;
    }),
  };
}

function slackTsSeconds(ts: string | undefined, fallbackMs: number): number {
  const seconds = ts ? Number(ts) : Number.NaN;
  return Number.isFinite(seconds) ? seconds : fallbackMs / 1000;
}

function historyLine(message: ThreadMessage): SlackLine | undefined {
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  if (isEventThreadMessage(message) || isHeldInputMessage(message)) {
    return undefined;
  }
  const isAssistant = message.role === "assistant";
  return {
    authorId: isAssistant
      ? ASSISTANT_AUTHOR_ID
      : (message.author?.userId ?? "unknown"),
    authorName: isAssistant
      ? undefined
      : message.author?.fullName || message.author?.userName,
    explicitMention: Boolean(message.meta?.explicitMention),
    isAssistant,
    isBot: !isAssistant && message.author?.isBot === true,
    text: message.text,
    ts: slackTsSeconds(message.meta?.slackTs, message.createdAtMs),
  };
}

function latestLine(message: Message): SlackLine {
  const actor = getMessageActorIdentity(message);
  return {
    authorId: message.author.userId,
    authorName:
      actor?.fullName ||
      actor?.userName ||
      message.author.fullName ||
      message.author.userName ||
      undefined,
    explicitMention: Boolean(message.isMention),
    isAssistant: false,
    isBot: message.author.isBot === true,
    text: parseContent(message).text,
    ts: slackTsSeconds(
      getMessageTimestamp(message),
      message.metadata.dateSent.getTime(),
    ),
  };
}

function combineLatest(messages: RouteMessage[]): RouteMessage {
  const first = messages[0]!;
  return {
    ...first,
    isBot: messages.some((message) => message.isBot),
    addressesAssistant: messages.some((message) => message.addressesAssistant),
    mentionedAuthorIds: [
      ...new Set(messages.flatMap((message) => message.mentionedAuthorIds)),
    ],
    text: messages.map((message) => message.text).join("\n"),
  };
}

export function buildSlackRouteInput(args: {
  assistant: SlackRouteAssistant;
  history: readonly ThreadMessage[];
  latest: readonly Message[];
}): Pick<RouteInboundMessageContext, "latest" | "messages"> {
  if (args.latest.length === 0) {
    throw new Error("Passive routing needs a latest message");
  }
  const latestIds = new Set(args.latest.map((message) => message.id));
  const byTs = (a: SlackLine, b: SlackLine) => a.ts - b.ts;
  const history = args.history
    .filter((message) => !latestIds.has(message.id))
    .flatMap((message) => historyLine(message) ?? [])
    .sort(byTs);
  const latest = args.latest.map(latestLine).sort(byTs);
  const names = new Map<string, string>();
  for (const line of [...history, ...latest]) {
    if (line.authorName) names.set(line.authorId, line.authorName);
  }
  const toRoute = (line: SlackLine) =>
    toRouteMessage(line, args.assistant, names);
  return {
    messages: history.map(toRoute),
    latest: combineLatest(latest.map(toRoute)),
  };
}
