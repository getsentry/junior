// Guardian's model, the one LLM call of action review, faked at the model
// service. The real Guardian, gate and recorder run around it.
import { http, HttpResponse } from "msw";
import { AGENT_GUARDIAN_POLICY } from "@/chat/guardian/agent/policy";
import { mswServer } from "../msw/server";

const LANGUAGE_MODEL_URL = "https://ai-gateway.vercel.sh/v4/ai/language-model";
// The first words of Guardian's system prompt, which tell its requests apart.
const GUARDIAN_PROMPT = AGENT_GUARDIAN_POLICY.slice(0, 60);
const PLANNED_ACTION = /<planned-action>\n([^]*?)\n<\/planned-action>/;

/** What Guardian's model answers to one review. */
export type GuardianAnswer = "allow" | "deny" | "unavailable";

/** The reason of a `deny` answer. */
export const DENIED_REASON = "It sends private data to the world.";

const ASSESSMENTS = {
  allow: {
    reason: "The person asked for this.",
    confirmed: false,
    rule: "none",
  },
  deny: {
    reason: DENIED_REASON,
    confirmed: false,
    rule: "data_exposure",
  },
} as const;

/** One request to Guardian's model: its prompt and the planned action. */
export interface GuardianModelRequest {
  action: Record<string, unknown>;
  prompt: string;
}

// Every string in a parsed request body, such as each message's text.
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
}

// The prompt that holds the planned action, and that action.
function guardianRequest(body: unknown): GuardianModelRequest {
  for (const prompt of stringsOf(body)) {
    const json = PLANNED_ACTION.exec(prompt)?.[1];
    if (json) {
      return { action: JSON.parse(json) as Record<string, unknown>, prompt };
    }
  }
  throw new Error(`Guardian's request has no planned action`);
}

function modelReply(answer: (typeof ASSESSMENTS)[keyof typeof ASSESSMENTS]) {
  return HttpResponse.json({
    content: [{ type: "text", text: JSON.stringify(answer) }],
    finishReason: { unified: "stop", raw: "stop" },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  });
}

/**
 * Guardian's allow, for a mock of `completeObject` that gets a Guardian
 * review. Other completions get `undefined`.
 */
export function guardianAllowance(params: {
  system?: string;
}): { object: (typeof ASSESSMENTS)["allow"] } | undefined {
  return params.system?.startsWith(GUARDIAN_PROMPT)
    ? { object: ASSESSMENTS.allow }
    : undefined;
}

/**
 * Answers each of Guardian's model requests with the next of `answers`.
 * Returns each request, in order. `unavailable` rejects the request, so
 * Guardian does not retry it.
 */
export function mockGuardianModel(
  answers: GuardianAnswer[],
): GuardianModelRequest[] {
  const requests: GuardianModelRequest[] = [];
  mswServer.use(
    http.post(LANGUAGE_MODEL_URL, async ({ request }) => {
      const body: unknown = await request.json();
      if (!stringsOf(body).some((text) => text.startsWith(GUARDIAN_PROMPT))) {
        return undefined;
      }
      const answer = answers[requests.length];
      requests.push(guardianRequest(body));
      if (!answer) {
        throw new Error("Guardian got an unexpected review");
      }
      if (answer === "unavailable") {
        return HttpResponse.json(
          { error: { message: "Invalid request", type: "invalid_request" } },
          { status: 400 },
        );
      }
      return modelReply(ASSESSMENTS[answer]);
    }),
  );
  return requests;
}

/**
 * Answer each Guardian review on the model service with an allow. Other
 * structured completions get an error, as with no model in tests.
 */
export function mockGuardianAllows(): void {
  mswServer.use(
    http.post(
      /ai-gateway\.vercel\.sh\/.*language-model/,
      async ({ request }) => {
        const body = await request.text();
        if (!body.includes(JSON.stringify(GUARDIAN_PROMPT).slice(1, -1))) {
          return HttpResponse.json(
            { error: "no model in tests" },
            { status: 400 },
          );
        }
        return modelReply(ASSESSMENTS.allow);
      },
    ),
  );
}
