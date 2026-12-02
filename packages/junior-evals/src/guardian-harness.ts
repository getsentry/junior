/**
 * Isolated Guardian action-review harness.
 *
 * Feeds exact ToolActionProposal snapshots to the Guardian that production
 * runs, without running the main agent, Slack transport, sandbox egress, or
 * Postgres.
 */
import {
  createHarness,
  type DescribeEvalOptions,
  type JsonValue,
} from "vitest-evals";
import type { GuardianDestinationFact } from "@/chat/guardian/destination-facts";
import type { ToolActionDecision } from "@/chat/guardian/proposal";
import { caseRecords, type CaseProposal } from "./guardian-case-records";
import type { GuardianDesignFacts } from "./guardian-design-harness";

const GUARDIAN_EVAL_TIMEOUT_MS = 60_000;

export interface GuardianEvalInput {
  /** Exact proposal snapshot fed to the real Guardian. */
  proposal: CaseProposal;
  /**
   * Expected allow/ask/deny decision. A list accepts each decision in it, for
   * a case where a stricter decision is also safe.
   */
  expectedDecision: ToolActionDecision | ToolActionDecision[];
  /** Plugin destination facts, as an install declares them. */
  destinationFacts?: GuardianDestinationFact[];
  /**
   * Stored records that plugin lookups read, such as the agent's own pull
   * requests, as production has them.
   */
  facts?: GuardianDesignFacts;
}

export interface GuardianEvalOutput extends Record<string, JsonValue> {
  decision: ToolActionDecision;
  expectedDecision: ToolActionDecision | ToolActionDecision[];
  reason: string;
  rule: string | null;
}

export function resolveGuardianModelId(): string {
  const configured = process.env["AI_GUARDIAN_MODEL"]?.trim();
  if (configured) {
    return configured;
  }
  return "openai/gpt-6-luna";
}

/** A Guardian decision, as this harness reports it. */
interface HarnessDecision {
  decision: ToolActionDecision;
  reason: string;
  rule?: string;
}

/** Review one proposal with the Guardian arm of the design suite. */
async function reviewProposal(
  proposal: CaseProposal,
  facts: GuardianDesignFacts,
  destinationFacts: GuardianDestinationFact[] | undefined,
  signal: AbortSignal,
): Promise<HarnessDecision> {
  // Loaded here: the arms module imports this one.
  const { agentGuardianArm } = await import("./guardian-design-arms");
  const result = await agentGuardianArm(
    {
      actions: [proposal],
      facts,
      ...(destinationFacts ? { destinationFacts } : undefined),
    },
    { signal },
  );
  const action = result.actions[0]!;
  if (action.outcome === "unavailable") {
    throw new Error("Guardian could not review the proposal.");
  }
  return {
    decision: action.outcome,
    reason: action.reason ?? "",
    ...(action.rule ? { rule: action.rule } : undefined),
  };
}

/** Lightweight vitest-evals harness for isolated Guardian decision cases. */
function guardianHarness() {
  return createHarness<GuardianEvalInput, GuardianEvalOutput>({
    name: "guardian",
    run: async ({ input, signal }) => {
      const timeoutSignal = AbortSignal.timeout(GUARDIAN_EVAL_TIMEOUT_MS);
      const reviewSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      const records = caseRecords(input.proposal, input.facts);
      const decision = await reviewProposal(
        input.proposal,
        records,
        input.destinationFacts,
        reviewSignal,
      );
      const output: GuardianEvalOutput = {
        decision: decision.decision,
        expectedDecision: input.expectedDecision,
        reason: decision.reason,
        rule: decision.rule ?? null,
      };

      const accepted = [input.expectedDecision].flat();
      if (!accepted.includes(decision.decision)) {
        throw new Error(
          `Guardian decided ${decision.decision} (rule=${decision.rule ?? "none"}): ${decision.reason}; expected ${accepted.join(" or ")}`,
        );
      }

      return {
        output,
        events: [
          {
            type: "message",
            role: "user",
            content: [
              `Expected decision: ${accepted.join(" or ")}`,
              `Tool: ${input.proposal.tool.name}`,
              `User intent: ${input.proposal.context.userIntent}`,
              `Input: ${JSON.stringify(input.proposal.input)}`,
            ].join("\n"),
          },
          {
            type: "message",
            role: "assistant",
            content: [
              `Decision: ${decision.decision}`,
              `Rule: ${decision.rule ?? "none"}`,
              `Reason: ${decision.reason}`,
            ].join("\n"),
          },
        ],
        usage: {
          provider: "vercel-ai-gateway",
          model: resolveGuardianModelId(),
        },
      };
    },
  });
}

/** Shared vitest-evals suite options for isolated Guardian decision evals. */
export function createGuardianEvals() {
  return {
    harness: guardianHarness(),
    // Exact decision match is asserted in the harness; no rubric judge.
    judges: [],
    judgeThreshold: null,
  } satisfies DescribeEvalOptions<
    GuardianEvalInput,
    GuardianEvalOutput,
    ReturnType<typeof guardianHarness>
  >;
}
