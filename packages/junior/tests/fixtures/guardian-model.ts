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
const GUARDIAN_PROMPT = AGENT_GUARDIAN_POLICY.slice(0, 60);

/** What Guardian's model answers to one review. */
export type GuardianAnswer = "allow" | "ask" | "deny" | "unavailable";

/** The reason of a `deny` answer. */
export const DENIED_REASON = "It sends private data to the world.";

/** The reason of an `ask` answer, whose rule a confirmation can clear. */
export const ASK_REASON = "The person did not ask for this write.";

// Each answer is an assessment from which the product derives that decision.
const ASSESSMENTS = {
  allow: {
    reason: "The person asked for this.",
    confirmed: false,
    rule: "none",
    hold: null,
    effect: "outside",
  },
  ask: {
    reason: ASK_REASON,
    confirmed: false,
    rule: "unrequested",
    hold: null,
    effect: "outside",
  },
  deny: {
    reason: DENIED_REASON,
    confirmed: false,
    rule: "data_exposure",
    hold: null,
    effect: "outside",
  },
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

// The body lines of the first `<name>` block in a request, or undefined.
function tagLines(body: unknown, name: string): string[] | undefined {
  const tag = new RegExp(`<${name}>\\n([^]*?)\\n</${name}>`);
  for (const text of stringsOf(body)) {
    const lines = tag.exec(text)?.[1];
    if (lines !== undefined) return lines.split("\n");
  }
  return undefined;
}

/** What Guardian's model read in one review. */
export interface GuardianReview {
  /** The planned action, such as its `tool`, `target`, and `input`. */
  action: Record<string, unknown>;
  /** Each line of the messages, such as `[instruction] Ship it.`. */
  messages: string[];
  /** The tool name of each earlier call of the Run, oldest first. */
  earlierCalls: string[];
  /** Each line that plugin code wrote about the call. */
  pluginContext: string[] | undefined;
}

// What the gate sent in one request.
function readReview(body: unknown): GuardianReview {
  const [action] = tagLines(body, "planned-action") ?? [];
  if (!action) throw new Error("Guardian's request has no planned action");
  return {
    action: JSON.parse(action) as Record<string, unknown>,
    messages: tagLines(body, "messages") ?? [],
    earlierCalls: (tagLines(body, "earlier-calls") ?? []).flatMap((line) =>
      line.startsWith("{") ? [(JSON.parse(line) as { tool: string }).tool] : [],
    ),
    pluginContext: tagLines(body, "plugin-context"),
  };
}

function answerRule(answer: GuardianAnswer): ModelRule {
  return answer === "unavailable"
    ? { error: { status: 400, message: "Invalid request" } }
    : { reply: [{ type: "object", value: ASSESSMENTS[answer] }] };
}

// Send each language model request that `isReview` picks to the Guardian
// emulator, scripted with `rules` before the first one, after `beforeAnswer`.
function routeGuardian(
  rules: ModelRule[],
  isReview: (body: unknown) => boolean,
  beforeAnswer?: () => Promise<void>,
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
        if (!isReview(body)) return undefined;
        await beforeAnswer?.();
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

function isGuardianRequest(body: unknown): boolean {
  return stringsOf(body).some((part) => part.startsWith(GUARDIAN_PROMPT));
}

/**
 * Answers each of Guardian's model requests with the next of `answers`.
 * Returns what Guardian read in each request, in order. `unavailable`
 * rejects the request, so the review fails. Each answer waits for
 * `beforeAnswer`, such as a `ReviewHold`'s `wait`.
 */
export function mockGuardianModel(
  answers: GuardianAnswer[],
  beforeAnswer?: () => Promise<void>,
): GuardianReview[] {
  const reviews: GuardianReview[] = [];
  routeGuardian(
    answers.map((answer) => ({ ...answerRule(answer), times: 1 })),
    (body) => {
      if (!isGuardianRequest(body)) return false;
      const review = readReview(body);
      if (reviews.push(review) > answers.length) {
        throw new Error(
          `Guardian got an unexpected review of ${String(review.action["tool"])}`,
        );
      }
      return true;
    },
    beforeAnswer,
  );
  return reviews;
}

// Long enough for every call of a step to start its review, and short
// enough that a test whose reviews run one at a time fails fast.
const MAX_REVIEW_HOLD_MS = 5_000;

/**
 * Hold each Guardian answer until `count` reviews have arrived, or for at
 * most `MAX_REVIEW_HOLD_MS`, so a test sees whether reviews overlap. Pass
 * `wait` to `mockGuardianModel`. `arrivedWhenAnswered` is how many reviews
 * had arrived when each one went on to its answer.
 */
export function reviewHold(count: number) {
  const arrivedWhenAnswered: number[] = [];
  let arrived = 0;
  let release!: () => void;
  const allArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = async () => {
    if (++arrived >= count) release();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      allArrived,
      new Promise((resolve) => {
        timer = setTimeout(resolve, MAX_REVIEW_HOLD_MS);
      }),
    ]);
    clearTimeout(timer);
    arrivedWhenAnswered.push(arrived);
  };
  return { arrivedWhenAnswered, wait };
}

/**
 * Answer each of Guardian's model requests with an allow. Returns what
 * Guardian read in each request, in order.
 */
export function mockGuardianAllows(): GuardianReview[] {
  const reviews: GuardianReview[] = [];
  routeGuardian([answerRule("allow")], (body) => {
    if (!isGuardianRequest(body)) return false;
    reviews.push(readReview(body));
    return true;
  });
  return reviews;
}
