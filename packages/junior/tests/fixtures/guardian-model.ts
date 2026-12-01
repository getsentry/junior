// Guardian's model, the one LLM call of action review, faked at the model
// service. The real reviewer, gate and recorder run around it.
import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";

const LANGUAGE_MODEL_URL = "https://ai-gateway.vercel.sh/v4/ai/language-model";
// The first words of Guardian's system prompt, which tell its requests apart.
const GUARDIAN_PROMPT = "You are judging one planned action";
const PLANNED_ACTION =
  /Planned action JSON:\n\n([^]*)\n\n>>> APPROVAL REQUEST END/;

/** What Guardian's model answers to one review. */
export type GuardianAnswer = "allow" | "deny" | "unavailable";

/** The reason of a `deny` answer. */
export const DENIED_REASON = "It sends private data to the world.";

const ASSESSMENTS = {
  allow: {
    riskLevel: "low",
    userAuthorization: "high",
    rule: "none",
    reason: "The person asked for this.",
  },
  deny: {
    riskLevel: "high",
    userAuthorization: "low",
    rule: "data_exposure",
    reason: DENIED_REASON,
  },
} as const;

// Every string in a parsed request body, such as each message's text.
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
}

// The proposal that the gate sent: the planned action JSON in the prompt.
function plannedAction(body: unknown): Record<string, unknown> {
  for (const text of stringsOf(body)) {
    const json = PLANNED_ACTION.exec(text)?.[1];
    if (json) return JSON.parse(json) as Record<string, unknown>;
  }
  throw new Error(`Guardian's request has no planned action`);
}

/**
 * Answers each of Guardian's model requests with the next of `answers`.
 * Returns the proposal of each request, in order. `unavailable` rejects the
 * request, so the reviewer does not retry it.
 */
export function mockGuardianModel(
  answers: GuardianAnswer[],
): Record<string, unknown>[] {
  const requests: Record<string, unknown>[] = [];
  mswServer.use(
    http.post(LANGUAGE_MODEL_URL, async ({ request }) => {
      const body: unknown = await request.json();
      if (!stringsOf(body).some((text) => text.startsWith(GUARDIAN_PROMPT))) {
        return undefined;
      }
      const answer = answers[requests.length];
      requests.push(plannedAction(body));
      if (!answer) {
        throw new Error("Guardian got an unexpected review");
      }
      if (answer === "unavailable") {
        return HttpResponse.json(
          { error: { message: "Invalid request", type: "invalid_request" } },
          { status: 400 },
        );
      }
      return HttpResponse.json({
        content: [{ type: "text", text: JSON.stringify(ASSESSMENTS[answer]) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1 },
          outputTokens: { total: 1, text: 1 },
        },
        warnings: [],
      });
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
        if (!body.includes("userAuthorization")) {
          return HttpResponse.json(
            { error: "no model in tests" },
            { status: 400 },
          );
        }
        return HttpResponse.json({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                riskLevel: "low",
                userAuthorization: "high",
                rule: "none",
                reason: "The person asked for this action.",
              }),
            },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        });
      },
    ),
  );
}
