import type {
  InboundMessageRoute,
  RouteInboundMessageContext,
} from "@sentry/junior-plugin-api";

type RouteRuleInput = Omit<RouteInboundMessageContext, "decider">;

function isEngaged({ messages, latest }: RouteRuleInput): boolean {
  return messages.some((message) =>
    message.isAssistant
      ? message.mentionedAuthorIds.includes(latest.authorId)
      : message.authorId === latest.authorId && message.addressesAssistant,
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
  return undefined;
}
