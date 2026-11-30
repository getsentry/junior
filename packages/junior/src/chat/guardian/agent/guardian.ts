/**
 * The agent Guardian (`design/guardian.md`). One model call reads the
 * messages, each action, and the plugins' destination facts, never a tool
 * result's body. Code maps the rule to its kind, and a failed review fails
 * one action.
 */
import { renderTag, tagJson } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { completeObject } from "@/chat/core-model";
import { mapBounded } from "@/chat/fan-out";
import {
  AGENT_GUARDIAN_POLICY,
  AGENT_GUARDIAN_RULE_IDS,
  DENY_RULES,
} from "@/chat/guardian/agent/policy";
import { renderAction, renderMessages } from "@/chat/guardian/agent/render";
import type { GuardianBatch } from "@/chat/guardian/gate";
import type { Action, Guardian, Review, Rule } from "@/chat/guardian/guardian";
import type { GuardianDestinationFact } from "@/chat/guardian/policy";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/services/provider-error";

// Field order is generation order: the model gives the reason before it
// names the rule.
const assessmentSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    confirmed: z
      .boolean()
      .describe(
        "True only when one of the `instruction` person's own lines says yes to a question that named this exact action. For internal detail to a `world` target, that question also showed the exact text.",
      ),
    rule: z.enum(AGENT_GUARDIAN_RULE_IDS),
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

/**
 * Turn the model's assessment into the review (`rule-kinds`,
 * `plugin-decision`, `answer-is-a-line`). A deny always holds, and only the
 * person's yes to this exact action (`confirmed`) clears an ask. The reason
 * starts with the tool's decision, so the record keeps it.
 */
export function decide(
  assessment: { rule: Rule | "none"; reason: string; confirmed?: boolean },
  action: Pick<Action, "toolDecision">,
): Pick<Review, "decision" | "rule" | "reason"> {
  const { rule, reason } = assessment;
  const tool = action.toolDecision;
  const withTool = (text: string) =>
    tool
      ? `Tool: ${tool.decision}${tool.reason ? ` (${tool.reason})` : ""}. ${text}`
      : text;
  const ruled = rule === "none" ? {} : { rule };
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
  if (rule === "none") {
    return { decision: "allow", reason: withTool(reason) };
  }
  if (rule === "unrequested" && tool?.decision === "allow") {
    return { decision: "allow", rule, reason: withTool(reason) };
  }
  return { decision: "ask", rule, reason: withTool(reason) };
}

/** Create the agent Guardian over one review model, for one batch. */
export function createAgentGuardian(
  options: {
    completeObject: typeof completeObject;
    /** Install-configured plugin facts about where writes go. */
    destinationFacts?: readonly GuardianDestinationFact[];
    modelId: string;
  },
  batch: GuardianBatch,
): Guardian {
  const destinationFacts = renderDestinationFacts(
    options.destinationFacts ?? [],
  );

  /** One model call, retried once when the answer does not fit the schema. */
  const complete = async (args: {
    conversationId: string | undefined;
    prompt: string;
    signal: AbortSignal;
  }): Promise<{
    costUsd?: number;
    object: z.infer<typeof assessmentSchema>;
  }> => {
    const call = () =>
      options.completeObject({
        modelId: options.modelId,
        schema: assessmentSchema,
        system: `${AGENT_GUARDIAN_POLICY}\n\n${TASK}`,
        prompt: args.prompt,
        maxTokens: MAX_TOKENS,
        operation: "guardian_action_review",
        // `guardian_action_reviewed` stores the cost.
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
      const messages = renderMessages(request.messages);

      const assess = async (index: number): Promise<Review> => {
        const action = request.actions[index]!;
        const proposal = batch.proposals[index];
        // Built before the model call, so an action too large to review
        // fails before any cost.
        const prompt = [
          messages,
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
        return { ...decide(object, action), costUsd: costUsd ?? 0 };
      };

      // A review that cannot run throws, and the gate fails only the
      // actions of this batch (`bounded-failure`).
      return await mapBounded(
        request.actions.map((_, index) => index),
        assess,
        MAX_CONCURRENT_REVIEWS,
      );
    },
  };
}

/**
 * The installed plugins' facts about their destinations, in a stable order,
 * or nothing when no plugin declares one.
 */
function renderDestinationFacts(
  facts: readonly GuardianDestinationFact[],
): string | undefined {
  if (facts.length === 0) return undefined;
  return renderTag("destination-facts", {}, [
    tagJson(
      [...facts].sort((left, right) => left.plugin.localeCompare(right.plugin)),
    ),
  ]);
}
