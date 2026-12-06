// Guardian's model, the one LLM call of action review, served by its own AI
// emulator. The forward handler authors no answer: emulator rules script
// each review. Its own emulator keeps these rules apart from the agent
// model's rules on the worker's AI emulator.
import type { Emulator } from "emulate";
import { bypass, http } from "msw";
import { AGENT_GUARDIAN_POLICY } from "@/chat/guardian/agent/policy";
import { mswServer } from "../msw/server";
import type { ModelRule } from "./ai-emulator";

const LANGUAGE_MODEL_PATH = "/v4/ai/language-model";
// The first words of Guardian's system prompt, which tell its requests apart.
const GUARDIAN_PROMPT = "You are judging one planned action";
const REVIEW_END = ">>> APPROVAL REQUEST END";
const PLANNED_ACTION = new RegExp(
  `Planned action JSON:\\n\\n([^]*)\\n\\n${REVIEW_END}`,
);

/** What Guardian's model answers to one review. */
export type GuardianAnswer = "allow" | "ask" | "deny" | "unavailable";

/** The reason of a `deny` answer. */
export const DENIED_REASON = "It sends private data to the world.";

/** The reason of an `ask` answer, whose rule a confirmation can clear. */
export const ASK_REASON = "The person did not ask for this write.";

const ASSESSMENTS = {
  allow: {
    riskLevel: "low",
    userAuthorization: "high",
    rule: "none",
    reason: "The person asked for this.",
  },
  ask: {
    riskLevel: "medium",
    userAuthorization: "low",
    rule: "unrequested_write",
    reason: ASK_REASON,
  },
  deny: {
    riskLevel: "high",
    userAuthorization: "low",
    rule: "data_exposure",
    reason: DENIED_REASON,
  },
} as const;

// The agent Guardian's answer: the person asked, and no confirmation.
const AGENT_ALLOW = {
  reason: "The person asked for this.",
  confirmed: false,
  rule: "none",
  hold: null,
  effect: "outside",
  ruleWithoutHold: "none",
} as const;

let guardianEmulator: Promise<Emulator> | undefined;

// One per test worker, as the AI emulator. It stops when the worker exits.
function startGuardianEmulator(): Promise<Emulator> {
  guardianEmulator ??= import("emulate").then(({ createEmulator }) =>
    createEmulator({ service: "ai", port: 0 }),
  );
  return guardianEmulator;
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

// The proposal that the gate sent: the planned action JSON in the prompt.
function plannedAction(body: unknown): Record<string, unknown> {
  for (const text of stringsOf(body)) {
    const json = PLANNED_ACTION.exec(text)?.[1];
    if (json) return JSON.parse(json) as Record<string, unknown>;
  }
  throw new Error(`Guardian's request has no planned action`);
}

function answerRule(answer: GuardianAnswer): ModelRule {
  return answer === "unavailable"
    ? { error: { status: 400, message: "Invalid request" } }
    : { reply: [{ type: "object", value: ASSESSMENTS[answer] }] };
}

// Send each language model request that `isReview` picks to the Guardian
// emulator, scripted with `rules` before the first one.
function routeGuardian(
  rules: ModelRule[],
  isReview: (text: string, body: unknown) => boolean,
): void {
  let scripted: Promise<Emulator> | undefined;
  const script = async () => {
    const emulator = await startGuardianEmulator();
    const response = await fetch(new URL("/_ai/rules", emulator.url), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        rules: rules.map((rule, index) => ({
          ...rule,
          id: `guardian-${index}`,
        })),
      }),
    });
    if (!response.ok) {
      throw new Error(`Guardian rules failed: ${await response.text()}`);
    }
    return emulator;
  };
  mswServer.use(
    http.post(
      (info) => new URL(info.request.url).pathname === LANGUAGE_MODEL_PATH,
      async ({ request }) => {
        // A clone, so a request that is not a review falls through unread.
        const text = await request.clone().text();
        const body: unknown = JSON.parse(text);
        if (!isReview(text, body)) return undefined;
        scripted ??= script();
        const emulator = await scripted;
        return await fetch(
          bypass(new URL(LANGUAGE_MODEL_PATH, emulator.url), {
            method: "POST",
            headers: request.headers,
            body: text,
            signal: request.signal,
          }),
        );
      },
    ),
  );
}

// The lines of the root user instructions section, which the prompt keeps
// outside the planned action JSON, fenced by a key of its own.
const ROOT_SECTION =
  /<root_user_instructions key="(\w+)">\n([^]*?)\n<\/root_user_instructions key="\1">/;

function rootLines(body: unknown): string[] | undefined {
  for (const text of stringsOf(body)) {
    const lines = ROOT_SECTION.exec(text)?.[2];
    if (lines !== undefined) return lines.split("\n");
  }
  return undefined;
}

// Answer each of Guardian's model requests with the next of `answers`, and
// hand each request's body to `record`.
function scriptGuardian(
  answers: GuardianAnswer[],
  record: (body: unknown) => number,
): void {
  routeGuardian(
    answers.map((answer) => ({ ...answerRule(answer), times: 1 })),
    (_text, body) => {
      if (!stringsOf(body).some((part) => part.startsWith(GUARDIAN_PROMPT))) {
        return false;
      }
      if (record(body) > answers.length) {
        throw new Error("Guardian got an unexpected review");
      }
      return true;
    },
  );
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
  scriptGuardian(answers, (body) => requests.push(plannedAction(body)));
  return requests;
}

/** What Guardian's model read in one review. */
export interface GuardianReview {
  proposal: Record<string, unknown>;
  /**
   * Each line of the root user instructions, with its author label, such
   * as `user: Ship it.`. Unset when the prompt has no such section.
   */
  rootLines: string[] | undefined;
}

/**
 * As `mockGuardianModel`, and returns the root user instruction lines of
 * each request with its proposal.
 */
export function mockGuardianReviews(
  answers: GuardianAnswer[],
): GuardianReview[] {
  const reviews: GuardianReview[] = [];
  scriptGuardian(answers, (body) =>
    reviews.push({ proposal: plannedAction(body), rootLines: rootLines(body) }),
  );
  return reviews;
}

/**
 * Answers each of the agent Guardian's model requests with an allow.
 * Returns the text of each request, in order.
 */
export function mockAgentGuardianModel(): string[] {
  const requests: string[] = [];
  routeGuardian(
    [{ reply: [{ type: "object", value: AGENT_ALLOW }] }],
    (text, body) => {
      if (
        !stringsOf(body).some((part) =>
          part.includes(AGENT_GUARDIAN_POLICY.slice(0, 60)),
        )
      ) {
        return false;
      }
      requests.push(text);
      return true;
    },
  );
  return requests;
}

/**
 * Answer each action review on the model service with an allow. Other
 * language model requests fail, as with no model in tests.
 */
export function mockGuardianAllows(): void {
  routeGuardian(
    [
      { match: { textContains: REVIEW_END }, ...answerRule("allow") },
      { error: { status: 400, message: "No model in tests" } },
    ],
    () => true,
  );
}
