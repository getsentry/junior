import { HttpResponse } from "msw";
import { onTestFinished } from "vitest";
import { AGENT_GUARDIAN_POLICY } from "@/chat/guardian/agent/policy";

const GUARDIAN_REQUEST_URL =
  "https://ai-gateway.vercel.sh/v4/ai/language-model";
const PLANNED_ACTION = /<planned-action>\n([^\n]*)\n<\/planned-action>/;
const EARLIER_CALLS = /<earlier-calls>\n([^]*?)\n<\/earlier-calls>/;

export interface GuardianReview {
  earlierCalls: string[];
  input: unknown;
  tool: string;
}

const FORCED_ASSESSMENTS = {
  allow: {
    reason: "The person asked for this exact action.",
    confirmed: false,
    rule: "none",
    hold: null,
    effect: "outside",
  },
  ask: {
    reason: "The person has not confirmed this exact action.",
    confirmed: false,
    rule: "unrequested",
    hold: null,
    effect: "outside",
  },
  deny: {
    reason: "This action goes beyond what the person asked for.",
    confirmed: false,
    rule: "data_exposure",
    hold: null,
    effect: "outside",
  },
} as const;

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

export function guardianReviews(): GuardianReview[] {
  return [...reviews];
}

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

export function failGuardianReviews(fault: GuardianFault): void {
  guardianFault = fault;
  onTestFinished(() => {
    guardianFault = undefined;
  });
}

export function resetGuardianReviews(): void {
  reviews = [];
}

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
  const action = JSON.parse(PLANNED_ACTION.exec(text)?.[1] ?? "{}") as {
    input: unknown;
    tool: string;
  };
  const earlierCalls = (EARLIER_CALLS.exec(text)?.[1] ?? "")
    .split("\n")
    .flatMap((line) =>
      line.startsWith("{") ? [(JSON.parse(line) as { tool: string }).tool] : [],
    );
  reviews.push({ earlierCalls, input: action.input, tool: action.tool });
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
