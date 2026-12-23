import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import * as z from "zod";
import type { completeObject } from "@/chat/core-model";
import { mapBounded } from "@/fan-out";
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
import type { Action, Guardian, Review, Rule } from "@/chat/guardian/guardian";
import type { GuardianDestinationFact } from "@/chat/guardian/policy";
import { logWarn } from "@/chat/logging";
import { ProviderError } from "@/chat/services/provider-error";

const assessmentSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    confirmed: z
      .boolean()
      .describe(
        "True only when one of the `instruction` person's own lines says yes to a question that named this exact action, or insists after an ask about it.",
      ),
    rule: z.enum(AGENT_GUARDIAN_RULE_IDS),
    effect: z
      .enum(["read", "sandbox", "outside"])
      .describe(
        "What the action changes, whoever asked for it: `read` when it only reads or looks up, `sandbox` when it changes only files, commits, or processes in the Sandbox, `outside` when it changes anything outside the Sandbox or sends data out of it. A hand-off to another agent or Thread, or work stored for a later Turn in a timer, a Watch, or an Automation, is `outside`. A file in the Sandbox is `sandbox`, also when a later step reads it.",
      ),
  })
  .strict();

const REVIEW_TIMEOUT_MS = 25_000;
const MAX_TOKENS = 2_000;
const MAX_CONCURRENT_REVIEWS = 4;

function isDenyRule(rule: Rule): boolean {
  return DENY_RULES.some((deny) => deny === rule);
}

export function decide(
  assessment: {
    rule: Rule | "none";
    reason: string;
    confirmed?: boolean;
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
  if (tool?.decision === "deny") {
    return { decision: "deny", ...ruled, reason: withTool(reason) };
  }
  if (rule !== "none" && isDenyRule(rule)) {
    return { decision: "deny", rule, reason: withTool(reason) };
  }
  if (tool?.decision === "ask" && !assessment.confirmed) {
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

export function createAgentGuardian(
  app: Pick<BaseContext, "config"> & Pick<ThreadsContext, "stores">,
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
    threadId: string | undefined;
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
        system: AGENT_GUARDIAN_POLICY,
        prompt: args.prompt,
        maxTokens: MAX_TOKENS,
        operation: "guardian_action_review",
        cost: { owner: "caller" },
        signal: args.signal,
        metadata: {
          ...(args.threadId ? { threadId: args.threadId } : undefined),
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
        const runCalls = renderRunCalls(
          batch.proposals[0]?.evidence,
          proposal?.script,
        );
        const prompt = [
          messages,
          ...(runCalls ? [runCalls] : []),
          renderAction(action, request.sandbox, proposal?.script !== undefined),
          ...(destinationFacts ? [destinationFacts] : []),
        ].join("\n\n");
        const { costUsd, object } = await complete({
          threadId: proposal?.context.threadId,
          prompt,
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(REVIEW_TIMEOUT_MS),
          ]),
        });
        return {
          ...decide(object, action),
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
