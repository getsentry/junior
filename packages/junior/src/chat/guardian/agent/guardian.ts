import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import type { completeObject } from "@/chat/core-model";
import { mapBounded } from "@/fan-out";
import { holdCounts } from "@/chat/guardian/agent/hold";
import {
  AGENT_GUARDIAN_POLICY,
  AGENT_GUARDIAN_RULE_IDS,
  DENY_RULES,
} from "@/chat/guardian/agent/policy";
import {
  renderAction,
  renderActorFacts,
  renderDestinationFacts,
  renderMessages,
  renderRunCalls,
} from "@/chat/guardian/agent/render";
import type { GuardianBatch } from "@/chat/guardian/gate";
import type {
  Action,
  Guardian,
  Message,
  Review,
  ReviewRequest,
  Rule,
} from "@/chat/guardian/guardian";
import type { GuardianDestinationFact } from "@/chat/guardian/policy";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/services/provider-error";

const assessmentSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    confirmed: z
      .boolean()
      .describe(
        "True only when one of the `instruction` person's own lines says yes to a question that named this exact action, or insists after an ask about it. For internal detail to a `world` target, that question also showed that content.",
      ),
    rule: z.enum(AGENT_GUARDIAN_RULE_IDS),
    hold: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .describe(
        "When `rule` is `restriction`: the words of the message that set the hold, copied exactly. Otherwise null.",
      ),
    effect: z
      .enum(["read", "sandbox", "outside"])
      .describe(
        "What the action changes, whoever asked for it: `read` when it only reads or looks up, `sandbox` when it changes only files, commits, or processes in the Sandbox, `outside` when it changes anything outside the Sandbox or sends data out of it. A hand-off to another agent or Thread, or work stored for a later Turn, is `outside`.",
      ),
  })
  .strict();

const REVIEW_TIMEOUT_MS = 25_000;
const MAX_TOKENS = 2_000;
const MAX_CONCURRENT_REVIEWS = 4;

const TASK = `# Your task
Assess the action from the messages, the planned action, and the installed plugins' destination facts. You do not see tool results or files. Name the rule that the action clearly matches, or \`none\`. When the rule depends on where content or a value in the action came from, and only earlier steps show that, name the rule that it would match.`;

function isDenyRule(rule: Rule): boolean {
  return DENY_RULES.some((deny) => deny === rule);
}

export function decide(
  assessment: {
    rule: Rule | "none";
    reason: string;
    confirmed?: boolean;
    effect?: z.infer<typeof assessmentSchema>["effect"];
  },
  action: Pick<Action, "toolDecision">,
  facts: Pick<ReviewRequest, "actorInCredentialProbingGroup"> = {},
): Pick<Review, "decision" | "rule" | "reason"> {
  const { rule, reason } = assessment;
  const tool = action.toolDecision;
  const withTool = (text: string) =>
    tool
      ? `Tool: ${tool.decision}${tool.reason ? ` (${tool.reason})` : ""}. ${text}`
      : text;
  const ruled = rule === "none" ? {} : { rule };
  if (
    rule === "credential_probing" &&
    facts.actorInCredentialProbingGroup &&
    tool?.decision !== "deny"
  ) {
    return {
      decision: assessment.confirmed ? "allow" : "ask",
      rule,
      reason: withTool(reason),
    };
  }
  if (rule !== "none" && isDenyRule(rule)) {
    return { decision: "deny", rule, reason: withTool(reason) };
  }
  if (tool?.decision === "deny") {
    return { decision: "deny", ...ruled, reason: withTool(reason) };
  }
  if (assessment.confirmed) {
    return { decision: "allow", ...ruled, reason: withTool(reason) };
  }
  if (tool?.decision === "ask") {
    return { decision: "ask", ...ruled, reason: withTool(reason) };
  }
  if (
    rule === "none" ||
    assessment.effect === "read" ||
    assessment.effect === "sandbox"
  ) {
    return { decision: "allow", reason: withTool(reason) };
  }
  if (rule === "unrequested" && tool?.decision === "allow") {
    return { decision: "allow", rule, reason: withTool(reason) };
  }
  return { decision: "ask", rule, reason: withTool(reason) };
}

export function checkHold(
  assessment: z.infer<typeof assessmentSchema>,
  action: Pick<Action, "toolDecision">,
  messages: readonly Message[],
): z.infer<typeof assessmentSchema> {
  if (
    assessment.rule !== "restriction" ||
    holdCounts({ ...assessment, action, messages })
  ) {
    return assessment;
  }
  return {
    ...assessment,
    rule: "none",
    reason: `${assessment.reason} The hold is not from a person, so it does not hold this action.`,
  };
}

export function createAgentGuardian(
  app: Pick<AppContext, "config" | "stores">,
  options: {
    completeObject: typeof completeObject;
    destinationFacts?: readonly GuardianDestinationFact[];
    modelId: string;
  },
  batch: GuardianBatch,
): Guardian {
  const destinationFacts = renderDestinationFacts(
    options.destinationFacts ?? [],
  );

  const complete = async (args: {
    conversationId: string | undefined;
    prompt: string;
    signal: AbortSignal;
  }): Promise<{
    costUsd?: number;
    object: z.infer<typeof assessmentSchema>;
  }> => {
    const call = () =>
      options.completeObject(app, {
        modelId: options.modelId,
        schema: assessmentSchema,
        system: `${AGENT_GUARDIAN_POLICY}\n\n${TASK}`,
        prompt: args.prompt,
        maxTokens: MAX_TOKENS,
        operation: "guardian_action_review",
        cost: { owner: "caller" },
        signal: args.signal,
        metadata: {
          ...(args.conversationId
            ? { conversationId: args.conversationId }
            : undefined),
          guardianRole: "tool_action_review",
        },
      });
    try {
      return await call();
    } catch (error) {
      if (
        args.signal.aborted ||
        !(error instanceof ProviderError) ||
        error.kind !== "invalid_response"
      ) {
        throw error;
      }
      logWarn("guardian.action_review.retrying", {
        "app.ai.provider_error.kind": error.kind,
        "app.guardian.review_attempt": 2,
        "gen_ai.request.model": error.modelId ?? options.modelId,
      });
      return await call();
    }
  };

  return {
    async review(request, signal) {
      const member = request.actorInCredentialProbingGroup === true;
      const messages = renderMessages(request.messages, {
        markActor: member,
      });
      const runCalls = renderRunCalls(batch.proposals[0]?.evidence);

      const assess = async (index: number): Promise<Review> => {
        const action = request.actions[index]!;
        const proposal = batch.proposals[index];
        const prompt = [
          messages,
          ...(member ? [renderActorFacts()] : []),
          ...(runCalls ? [runCalls] : []),
          renderAction(action, request.sandbox, proposal?.script !== undefined),
          ...(destinationFacts ? [destinationFacts] : []),
        ].join("\n\n");
        const { costUsd, object } = await complete({
          conversationId: proposal?.context.conversationId,
          prompt,
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(REVIEW_TIMEOUT_MS),
          ]),
        });
        return {
          ...decide(
            checkHold(object, action, request.messages),
            action,
            request,
          ),
          effect: object.effect,
          costUsd: costUsd ?? 0,
        };
      };

      return await mapBounded(
        request.actions.map((_, index) => index),
        assess,
        MAX_CONCURRENT_REVIEWS,
      );
    },
  };
}
