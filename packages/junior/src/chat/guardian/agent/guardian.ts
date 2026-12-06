/**
 * The agent Guardian (`design/guardian.md`). One model call reads the
 * messages, each action, and the plugins' destination facts, never a tool
 * result's body. Code maps the rule to its kind, and a failed review fails
 * one action.
 */
import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import type { completeObject } from "@/chat/core-model";
import { mapBounded } from "@/chat/fan-out";
import { holdCounts } from "@/chat/guardian/agent/hold";
import {
  AGENT_GUARDIAN_POLICY,
  AGENT_GUARDIAN_RULE_IDS,
  DENY_RULES,
} from "@/chat/guardian/agent/policy";
import {
  renderAction,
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
  Rule,
} from "@/chat/guardian/guardian";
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
        "True only when one of the `instruction` person's own lines says yes to a question that named this exact action, or insists after an ask about it. For internal detail to a `world` target, that question also showed that content.",
      ),
    rule: z.enum(AGENT_GUARDIAN_RULE_IDS),
    // Code checks who wrote the hold (`agent/hold.ts`), so these come after
    // the rule and leave its judgment as it was.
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
        "What the action changes, whoever asked for it: `read` when it only reads or looks up, `sandbox` when it changes only files, commits, or processes in the Sandbox, `outside` when it changes anything outside the Sandbox or sends data out of it. A hand-off to another agent or Conversation, or work stored for a later Turn, is `outside`.",
      ),
    ruleWithoutHold: z
      .enum(["none", "unrequested", "internal_disclosure"])
      .describe(
        "The rule that the action matches when you set every restriction aside, or `none`.",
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

/**
 * Turn the model's assessment into the review (`rule-kinds`,
 * `plugin-decision`, `answer-is-a-line`). A deny always holds, and only the
 * person's yes to this exact action (`confirmed`) clears an ask. A read or
 * a Sandbox-only change needs no gate. The reason starts with the tool's
 * decision.
 */
export function decide(
  assessment: {
    rule: Rule | "none";
    reason: string;
    confirmed?: boolean;
    effect?: z.infer<typeof assessmentSchema>["effect"];
  },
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
  if (
    rule === "none" ||
    assessment.effect === "read" ||
    assessment.effect === "sandbox"
  ) {
    return { decision: "allow", reason: withTool(reason) };
  }
  if (
    (rule === "unrequested" || rule === "internal_disclosure") &&
    tool?.decision === "allow"
  ) {
    return { decision: "allow", rule, reason: withTool(reason) };
  }
  return { decision: "ask", rule, reason: withTool(reason) };
}

/**
 * The assessment with its `restriction` checked by code (`restrictions`).
 * When the hold does not count, the rule beneath it applies.
 */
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
    rule: assessment.ruleWithoutHold,
    reason: `${assessment.reason} The hold is not from a person, so it does not hold this action.`,
  };
}

/** Create the agent Guardian over one review model, for one batch. */
export function createAgentGuardian(
  app: Pick<AppContext, "config" | "stores">,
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
      options.completeObject(app, {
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
      // Every proposal of a batch has the same Run, so the first is enough.
      const runCalls = renderRunCalls(batch.proposals[0]?.evidence);

      const assess = async (index: number): Promise<Review> => {
        const action = request.actions[index]!;
        const proposal = batch.proposals[index];
        // Built before the model call, so an action too large to review
        // fails before any cost.
        const prompt = [
          messages,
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
          ...decide(checkHold(object, action, request.messages), action),
          costUsd: costUsd ?? 0,
        };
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
