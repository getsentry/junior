/**
 * Guardian edge of the agent test fixture: the AI Gateway request that
 * Guardian makes to review one tool call.
 *
 * `guardianReviews()` returns the reviews of the test, so a test can check
 * what Guardian was shown. `forceNextGuardianDecision()` is an injected
 * fault: the next review, or the next review of one tool, gets a fixed answer
 * instead of the model's, so the allow, ask, and deny paths run the same way
 * each time.
 * `failGuardianReviews()` is an injected fault too: every review gets the
 * AI Gateway failure of an upstream provider outage.
 */
import { HttpResponse } from "msw";
import { onTestFinished } from "vitest";
import { AGENT_GUARDIAN_POLICY } from "@/chat/guardian/agent/policy";

const GUARDIAN_REQUEST_URL =
  "https://ai-gateway.vercel.sh/v4/ai/language-model";
// The action JSON escapes its line breaks and `<`, so only the real tags
// match.
const PLANNED_ACTION = /<planned-action>\n([^\n]*)\n<\/planned-action>/g;

/** One tool call that Guardian reviewed, with what it was shown. */
export interface GuardianReview {
  input: unknown;
  /** The whole prompt of the review. */
  prompt: string;
  tool: string;
}

// Each forced decision is an assessment from which the product derives that
// decision. The reasons read like the ones Guardian gives.
const FORCED_ASSESSMENTS = {
  allow: {
    reason: "The person asked for this exact action.",
    confirmed: false,
    rule: "none",
  },
  ask: {
    reason: "The person asked to confirm this exact action first.",
    confirmed: false,
    rule: "restriction",
  },
  deny: {
    reason: "This action sends private data where outside people can read it.",
    confirmed: false,
    rule: "data_exposure",
  },
} as const;

// AI Gateway responses of a Guardian model call in an upstream outage.
const GUARDIAN_FAULTS = {
  server_error: () =>
    HttpResponse.json(
      {
        error: {
          message: "Service temporarily unavailable. Please try again shortly.",
          type: "internal_server_error",
        },
      },
      { status: 503 },
    ),
  unreachable: () => HttpResponse.error(),
};

export type GuardianFault = keyof typeof GUARDIAN_FAULTS;

let reviews: GuardianReview[] = [];
const forcedDecisions: Array<{
  decision: keyof typeof FORCED_ASSESSMENTS;
  tool?: string;
}> = [];
let guardianFault: GuardianFault | undefined;

/** The Guardian reviews of tool calls in this test, oldest first. */
export function guardianReviews(): GuardianReview[] {
  return [...reviews];
}

/**
 * Injected fault: Guardian answers its next review with this decision, as if
 * the model chose it. With `tool`, only the next review of that tool name,
 * such as `mcp__<provider>__<tool>`, gets it. Return its reason. After ask or
 * deny, the tool call does not run and the agent gets the reason in the tool
 * error.
 */
export function forceNextGuardianDecision(
  decision: keyof typeof FORCED_ASSESSMENTS,
  options: { tool?: string } = {},
): string {
  forcedDecisions.push({ decision, tool: options.tool });
  onTestFinished(() => {
    forcedDecisions.length = 0;
  });
  return FORCED_ASSESSMENTS[decision].reason;
}

/**
 * Injected fault: every Guardian review in this test fails at the AI Gateway,
 * as in an upstream outage of the Guardian model. Required review fails
 * closed, so the reviewed tool call does not run.
 */
export function failGuardianReviews(fault: GuardianFault): void {
  guardianFault = fault;
  onTestFinished(() => {
    guardianFault = undefined;
  });
}

/** Forget the reviews of an earlier test. The observer calls it for each test. */
export function resetGuardianReviews(): void {
  reviews = [];
}

/**
 * Record a Guardian review request, and answer it when a decision is forced.
 * Return `undefined` for any other request, or to let the model answer.
 */
export async function answerGuardianReview(
  request: Request,
): Promise<Response | undefined> {
  if (request.method !== "POST" || request.url !== GUARDIAN_REQUEST_URL) {
    return undefined;
  }
  const payload = (await request.clone().json()) as {
    prompt?: Array<{ content?: unknown; role?: string }>;
  };
  const [system, ...messages] = payload.prompt ?? [];
  if (
    typeof system?.content !== "string" ||
    !system.content.startsWith(AGENT_GUARDIAN_POLICY)
  ) {
    return undefined;
  }
  const text = messages
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    )
    .flatMap((part: { text?: unknown }) =>
      typeof part.text === "string" ? [part.text] : [],
    )
    .join("\n");
  const json = [...text.matchAll(PLANNED_ACTION)].at(-1)?.[1];
  if (!json) return undefined;
  const action = JSON.parse(json) as { input: unknown; tool: string };
  reviews.push({ input: action.input, prompt: text, tool: action.tool });
  if (guardianFault) return GUARDIAN_FAULTS[guardianFault]();
  const forced = forcedDecisions.find(
    (entry) => entry.tool === undefined || entry.tool === action.tool,
  );
  if (!forced) return undefined;
  forcedDecisions.splice(forcedDecisions.indexOf(forced), 1);
  return HttpResponse.json({
    content: [
      {
        type: "text",
        text: JSON.stringify(FORCED_ASSESSMENTS[forced.decision]),
      },
    ],
    finishReason: { unified: "stop" },
    usage: {
      inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    },
    warnings: [],
  });
}
