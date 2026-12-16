import type {
  InboundMessageRoute,
  RouteInboundMessageContext,
  RouteMessage,
} from "@sentry/junior-plugin-api";

type RouteRuleInput = Omit<RouteInboundMessageContext, "decider">;

function lastIndex(
  messages: readonly RouteMessage[],
  test: (message: RouteMessage) => boolean,
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (test(messages[index]!)) return index;
  }
  return -1;
}

function isEngaged({ messages, latest }: RouteRuleInput): boolean {
  if (messages[0]?.isAssistant) return true;
  return messages.some((message) =>
    message.isAssistant
      ? message.mentionedAuthorIds.includes(latest.authorId)
      : message.authorId === latest.authorId && message.addressesAssistant,
  );
}

function isFloorTaken({ messages, latest }: RouteRuleInput): boolean {
  const lastAssistant = lastIndex(messages, (message) => message.isAssistant);
  const lastAddress = lastIndex(
    messages,
    (message) =>
      message.authorId === latest.authorId && message.addressesAssistant,
  );
  if (lastAssistant <= lastAddress) return false;
  return messages
    .slice(lastAssistant + 1)
    .some(
      (message) =>
        !message.isAssistant &&
        !message.isBot &&
        message.authorId !== latest.authorId,
    );
}

export function routeByRules(
  input: RouteRuleInput,
): InboundMessageRoute | undefined {
  const { latest } = input;
  if (latest.isBot) return { route: "stay_quiet", reason: "bot_author" };
  if (latest.addressesAssistant) return { route: "reply", reason: "addressed" };
  if (latest.mentionedAuthorIds.length > 0) {
    return { route: "stay_quiet", reason: "mentions_other" };
  }
  if (!isEngaged(input)) return { route: "stay_quiet", reason: "not_engaged" };
  if (isFloorTaken(input)) {
    return { route: "stay_quiet", reason: "floor_taken" };
  }
  return undefined;
}
