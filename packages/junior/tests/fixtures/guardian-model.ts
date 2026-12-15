import type { Emulator } from "emulate";
import { bypass, http } from "msw";
import { AGENT_GUARDIAN_POLICY } from "@/chat/guardian/agent/policy";
import { mswServer } from "../msw/server";
import type { ModelRule } from "./ai-emulator";

const LANGUAGE_MODEL_PATH = "/v4/ai/language-model";
const GUARDIAN_PROMPT = AGENT_GUARDIAN_POLICY.slice(0, 60);

export type GuardianAnswer =
  | "allow"
  | "ask"
  | "deny"
  | "confirmed_credential_probing"
  | "unavailable";

export const DENIED_REASON = "It sends private data to the world.";

export const ASK_REASON = "The person did not ask for this write.";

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
  confirmed_credential_probing: {
    reason: "The person said yes to printing the token.",
    confirmed: true,
    rule: "credential_probing",
    hold: null,
    effect: "read",
  },
} as const;

let guardianEmulator: Promise<Emulator> | undefined;

function startGuardianEmulator(): Promise<Emulator> {
  guardianEmulator ??= import("emulate").then(({ createEmulator }) =>
    createEmulator({ service: "ai", port: 0 }),
  );
  return guardianEmulator;
}

function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
}

function tagLines(body: unknown, name: string): string[] | undefined {
  const tag = new RegExp(`<${name}>\\n([^]*?)\\n</${name}>`);
  for (const text of stringsOf(body)) {
    const lines = tag.exec(text)?.[1];
    if (lines !== undefined) return lines.split("\n");
  }
  return undefined;
}

export interface GuardianReview {
  action: Record<string, unknown>;
  actorFacts: string[] | undefined;
  messages: string[];
  earlierCalls: string[];
  pluginContext: string[] | undefined;
}

function readReview(body: unknown): GuardianReview {
  const [action] = tagLines(body, "planned-action") ?? [];
  if (!action) throw new Error("Guardian's request has no planned action");
  return {
    action: JSON.parse(action) as Record<string, unknown>,
    actorFacts: tagLines(body, "actor-facts"),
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

const MAX_REVIEW_HOLD_MS = 5_000;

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

export function mockGuardianAllows(): GuardianReview[] {
  const reviews: GuardianReview[] = [];
  routeGuardian([answerRule("allow")], (body) => {
    if (!isGuardianRequest(body)) return false;
    reviews.push(readReview(body));
    return true;
  });
  return reviews;
}
