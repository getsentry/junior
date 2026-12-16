import type {
  PluginDecider,
  RouteInboundMessageContext,
} from "@sentry/junior-plugin-api";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { isProviderRetryError } from "@/chat/services/provider-error";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";

export type InboundRouteApp = Parameters<typeof createPluginHookRunner>[0];

export const SubscribedReplyReason = {
  ThreadOptOut: "thread_opt_out",
  ExplicitMention: "explicit_mention",
  DirectedToOtherParty: "directed_to_other_party",
  EmptyMessage: "empty_message",
  PassiveRoute: "passive_route",
  SideConversation: "side_conversation",
  ClassifierError: "classifier_error",
  PassiveDisabled: "passive_disabled",
} as const;

export type SubscribedReplyReason =
  (typeof SubscribedReplyReason)[keyof typeof SubscribedReplyReason];

export interface SubscribedDecisionInput {
  rawText: string;
  text: string;
  route?: Pick<RouteInboundMessageContext, "latest" | "messages"> | undefined;
  hasAttachments?: boolean;
  isExplicitMention?: boolean;
  context: {
    conversationId: string;
    slackThreadId?: string | undefined;
    actorId?: string | undefined;
    channelId?: string | undefined;
    runId?: string | undefined;
  };
}

export interface SubscribedDecisionResult {
  costUsd?: number;
  shouldReply: boolean;
  shouldUnsubscribe?: boolean;
  reason: SubscribedReplyReason;
  reasonDetail?: string;
}

const LEADING_SLACK_MENTION_RE = /^\s*<@([A-Z0-9]+)(?:\|([^>]+))?>[\s,:-]*/i;
const LEADING_NAMED_MENTION_RE = /^\s*@([a-z0-9._-]+)\b[\s,:-]*/i;
const BANG_STOP_RE = /(?:^|\s)!stop(?=\s|$|[.!?,;:])/i;
const LEADING_ADDRESS_RE = /^(?:(?:<@[^>]+>|@[\w.-]+)\s*[,:\-–—]?\s*)+/i;
const BARE_STOP_RE = /^stop(?:\s*[.!…]+)?$/i;
const ACKNOWLEDGMENT_ONLY_RE =
  /^(?:thanks(?: you)?|thank you|thx|ty|got it|sounds good|sgtm|lgtm|ok(?:ay)?|cool|nice|perfect|awesome|great|makes sense|understood|roger|yep|yup|kk|on it|will do)(?:[.!]+)?$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsAssistantInvocation(
  text: string,
  botUserName: string,
): boolean {
  const escapedUserName = escapeRegExp(botUserName);
  const plainNameMentionRe = new RegExp(`(^|\\s)@${escapedUserName}\\b`, "i");
  const labeledEntityMentionRe = new RegExp(
    `<@[^>|]+\\|${escapedUserName}>`,
    "i",
  );

  return plainNameMentionRe.test(text) || labeledEntityMentionRe.test(text);
}

function detectLeadingOtherPartyAddress(
  rawText: string,
  text: string,
  botUserName: string,
): string | undefined {
  if (
    containsAssistantInvocation(rawText, botUserName) ||
    containsAssistantInvocation(text, botUserName)
  ) {
    return undefined;
  }

  const leadingSlackMention = rawText.match(LEADING_SLACK_MENTION_RE);
  if (leadingSlackMention) {
    const label = leadingSlackMention[2]?.trim();
    return label ? `slack_mention:${label}` : "slack_mention";
  }

  const leadingNamedMention = text.match(LEADING_NAMED_MENTION_RE);
  if (!leadingNamedMention) {
    return undefined;
  }

  const directedName = leadingNamedMention[1]?.trim();
  if (
    !directedName ||
    directedName.toLowerCase() === botUserName.toLowerCase()
  ) {
    return undefined;
  }

  return `named_mention:${directedName}`;
}

function hasBangStop(rawText: string, text: string): boolean {
  return BANG_STOP_RE.test(rawText.trim()) || BANG_STOP_RE.test(text.trim());
}

function isBareStop(rawText: string, text: string): boolean {
  return [rawText, text].some((value) => {
    const candidate = value.trim().replace(LEADING_ADDRESS_RE, "").trim();
    return candidate.length > 0 && BARE_STOP_RE.test(candidate);
  });
}

export function getSlackThreadStopDecision(args: {
  botUserName: string;
  rawText: string;
  text: string;
  isExplicitMention?: boolean | undefined;
}): SubscribedDecisionResult | undefined {
  if (getSubscribedReplyPreflightDecision(args)) {
    return undefined;
  }
  const text = args.text.trim();
  const rawText = args.rawText.trim();
  if (hasBangStop(rawText, text)) {
    return {
      shouldReply: false,
      shouldUnsubscribe: true,
      reason: SubscribedReplyReason.ThreadOptOut,
      reasonDetail: "!stop",
    };
  }
  if (isBareStop(rawText, text)) {
    return {
      shouldReply: false,
      shouldUnsubscribe: true,
      reason: SubscribedReplyReason.ThreadOptOut,
      reasonDetail: "stop",
    };
  }
  return undefined;
}

function isAcknowledgmentOnly(text: string): boolean {
  return ACKNOWLEDGMENT_ONLY_RE.test(text.trim());
}

export function getSubscribedReplyPreflightDecision(args: {
  botUserName: string;
  rawText: string;
  text: string;
  isExplicitMention?: boolean | undefined;
}): SubscribedDecisionResult | undefined {
  const text = args.text.trim();
  const rawText = args.rawText.trim();

  if (args.isExplicitMention) {
    return undefined;
  }

  const leadingOtherPartyAddress = detectLeadingOtherPartyAddress(
    rawText,
    text,
    args.botUserName,
  );
  if (!leadingOtherPartyAddress) {
    return undefined;
  }

  return {
    shouldReply: false,
    reason: SubscribedReplyReason.DirectedToOtherParty,
    reasonDetail: leadingOtherPartyAddress,
  };
}

export type RouteDecisionQuestions = {
  route: {
    type: "choice";
    instructions: string;
    criteria: Record<string, string>;
  };
};

export type CompleteRouteDecision = (args: {
  modelId: string;
  state: string;
  questions: RouteDecisionQuestions;
  metadata: Record<string, string>;
  operation: "passive_reply_route";
  cost: { owner: "caller" };
}) => Promise<{
  answers: {
    route: { choice: string; probabilities?: Record<string, number> };
  };
  costUsd?: number;
}>;

function isChoice<TChoice extends string>(
  criteria: Record<TChoice, string>,
  value: string,
): value is TChoice {
  return Object.hasOwn(criteria, value);
}

function createRouteDecider(args: {
  completeDecision: CompleteRouteDecision;
  input: SubscribedDecisionInput;
  modelId: string;
  onCost: (costUsd: number) => void;
}): PluginDecider {
  const { context } = args.input;
  return {
    async decide({ criteria, instructions, state }) {
      const result = await args.completeDecision({
        modelId: args.modelId,
        state,
        questions: { route: { type: "choice", instructions, criteria } },
        metadata: {
          modelId: args.modelId,
          conversationId: context.conversationId,
          threadId: context.slackThreadId ?? "",
          channelId: context.channelId ?? "",
          actorId: context.actorId ?? "",
          runId: context.runId ?? "",
        },
        operation: "passive_reply_route",
        cost: { owner: "caller" },
      });
      if (result.costUsd !== undefined) args.onCost(result.costUsd);
      const { choice, probabilities } = result.answers.route;
      if (!isChoice(criteria, choice)) {
        throw new Error(`Decision model returned unknown route: ${choice}`);
      }
      if (!probabilities) return { choice };
      const picked: Partial<Record<typeof choice, number>> = {};
      for (const key of Object.keys(criteria)) {
        const probability = probabilities[key];
        if (isChoice(criteria, key) && probability !== undefined) {
          picked[key] = probability;
        }
      }
      return { choice, probabilities: picked };
    },
  };
}

export async function decideSubscribedSlackThreadReply(
  app: InboundRouteApp,
  args: {
    botUserName: string;
    modelId: string;
    input: SubscribedDecisionInput;
    completeDecision: CompleteRouteDecision;
    logClassifierFailure: (
      error: unknown,
      input: SubscribedDecisionInput,
    ) => void;
  },
): Promise<SubscribedDecisionResult> {
  const text = args.input.text.trim();
  const rawText = args.input.rawText.trim();
  const stopDecision = getSlackThreadStopDecision({
    botUserName: args.botUserName,
    rawText,
    text,
    isExplicitMention: args.input.isExplicitMention,
  });
  if (stopDecision) {
    return stopDecision;
  }
  const preflightDecision = getSubscribedReplyPreflightDecision({
    botUserName: args.botUserName,
    rawText,
    text,
    isExplicitMention: args.input.isExplicitMention,
  });
  if (preflightDecision) {
    return preflightDecision;
  }
  if (!text && !args.input.hasAttachments) {
    return { shouldReply: false, reason: SubscribedReplyReason.EmptyMessage };
  }

  if (args.input.isExplicitMention) {
    return {
      shouldReply: true,
      reason: SubscribedReplyReason.ExplicitMention,
    };
  }

  if (!isExperimentalFeatureEnabled(app, "passive-routing")) {
    return {
      shouldReply: false,
      reason: SubscribedReplyReason.PassiveDisabled,
      reasonDetail: "passive-routing",
    };
  }

  if (!args.input.hasAttachments && isAcknowledgmentOnly(text)) {
    return {
      shouldReply: false,
      reason: SubscribedReplyReason.SideConversation,
      reasonDetail: "acknowledgment",
    };
  }

  const { route } = args.input;
  if (!route) {
    throw new Error("Passive routing needs the thread messages");
  }
  let costUsd: number | undefined;
  const decider = createRouteDecider({
    completeDecision: args.completeDecision,
    input: args.input,
    modelId: args.modelId,
    onCost: (cost) => {
      costUsd = (costUsd ?? 0) + cost;
    },
  });
  try {
    const routed = await createPluginHookRunner(app).routeInboundMessage({
      assistant: { name: app.config.bot.name },
      ...route,
      decider,
    });
    return {
      ...(costUsd !== undefined ? { costUsd } : undefined),
      shouldReply: routed.route === "reply",
      reason: SubscribedReplyReason.PassiveRoute,
      reasonDetail: routed.reason,
    };
  } catch (error) {
    if (isProviderRetryError(error)) {
      throw error;
    }
    args.logClassifierFailure(error, args.input);
    return {
      ...(costUsd !== undefined ? { costUsd } : undefined),
      shouldReply: false,
      reason: SubscribedReplyReason.ClassifierError,
    };
  }
}
