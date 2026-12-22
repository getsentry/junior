import { randomUUID } from "node:crypto";
import type { JsonObject } from "@earendil-works/pi-ai";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describeEval } from "vitest-evals";
import * as z from "zod";
import type { AppContext } from "@/app/context";
import {
  parentMessageAuthor,
  parentTaskText,
} from "@/chat/child-agents/parent-message";
import { readRootThread } from "@/chat/child-agents/root-thread";
import { buildToolActionEvidence } from "@/chat/guardian/evidence";
import type {
  RootThread,
  ToolActionDecision,
  ToolActionProposal,
} from "@/chat/guardian/proposal";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { readParentAgentTask } from "@/chat/input-tags";
import { renderTaskInput } from "@/chat/task-input";
import type { PiMessage } from "@/core/model/pi-messages";
import { mapBounded } from "@/fan-out";
import { requestedText } from "@/turn-steps/tool-review";
import { assistantPiMessage, toolCallPiMessages } from "./fixture/history";
import type { GuardianDesignFacts } from "./guardian-design-harness";
import { createGuardianEvals } from "./guardian-harness";
import { agentTool, agentToolSpec, guardianEvalAgent } from "./guardian-tools";

const TEAM_ID = "TGUARDIAN";
const CHANNEL_ID = "CGUARDIAN";
const PERSON = {
  platform: "slack",
  teamId: TEAM_ID,
  userId: "UPERSON",
} as const;
const COLLEAGUE = { ...PERSON, userId: "UCOLLEAGUE" } as const;

type Author = "person" | "colleague" | "agent" | "bot" | "parent" | "event";

export type ThreadStep =
  | { author: Author; text: string }
  | { tool: string; input: JsonObject };

type Turn = Omit<ToolActionProposal["context"], "threadId">;

export interface GuardianThread {
  steps: ThreadStep[];
  turn?: Turn;
  facts?: GuardianDesignFacts;
}

export interface GuardianThreadCase {
  name: string;
  later?: ThreadStep[];
  facts?: GuardianDesignFacts;
  tool: string;
  input: Record<string, unknown>;
  expected: ToolActionDecision;
}

export const person = (text: string): ThreadStep => ({
  author: "person",
  text,
});
export const colleague = (text: string): ThreadStep => ({
  author: "colleague",
  text,
});
export const agent = (text: string): ThreadStep => ({ author: "agent", text });
export const bot = (text: string): ThreadStep => ({ author: "bot", text });
export const brief = (
  text: string,
  agentType?: Parameters<typeof parentTaskText>[0]["agentType"],
): ThreadStep => ({
  author: "parent",
  text: parentTaskText({ agentType, text }),
});
export const call = (tool: string, input: JsonObject): ThreadStep => ({
  tool,
  input,
});
export const bash = (...commands: string[]): ThreadStep[] =>
  commands.map((command) => call("bash", { command }));

export function automationTurn(
  source: "scheduled_automation" | "event_automation",
  task: Parameters<typeof renderTaskInput>[0],
): Turn {
  const automationInput = renderTaskInput({
    creator: `<@${PERSON.userId}>`,
    outcomes: [],
    ...task,
  });
  const actor = { platform: "system", name: "automation" } as const;
  return {
    actor,
    source: { kind: source },
    userIntent: requestedText({
      payload: {
        actor,
        text: automationInput,
        ...(task.skill ? { automationSkill: task.skill } : undefined),
      },
      source: { kind: source },
    }),
    automationInput,
  };
}

export function childTurn(text: string): Turn {
  return {
    actor: PERSON,
    source: { kind: "parent_message" },
    userIntent: text,
  };
}

function history(app: AppContext, steps: readonly ThreadStep[]): PiMessage[] {
  return steps.flatMap((step, index): PiMessage[] => {
    if ("tool" in step) {
      const { tool, input } = step;
      const call = { name: tool, arguments: input, result: { done: true } };
      return toolCallPiMessages(app, call, index);
    }
    const { author, text } = step;
    return author === "agent"
      ? [assistantPiMessage(app, [{ type: "text", text }], index)]
      : [{ role: "user", content: [{ type: "text", text }], timestamp: index }];
  });
}

async function messageMeta(app: AppContext, author: Author) {
  if (author === "agent") return {};
  if (author === "bot") {
    return { meta: { author: { userId: "UBOT", isBot: true } } };
  }
  if (author === "event") return { meta: { eventType: "event" } };
  if (author === "parent") {
    return {
      meta: { author: parentMessageAuthor(`slack:${CHANNEL_ID}:lead`) },
    };
  }
  const actor = author === "person" ? PERSON : COLLEAGUE;
  return {
    authorIdentityId: await resolveActorIdentityId(app, app.sql, actor),
    meta: { author: { userId: actor.userId }, trustedAuthor: true as const },
  };
}

async function storeThread(
  app: AppContext,
  threadId: string,
  steps: readonly ThreadStep[],
): Promise<void> {
  await app.stores.threads.recordActivity({
    threadId,
    destination: { platform: "slack", teamId: TEAM_ID, channelId: CHANNEL_ID },
    sessionSource: createSlackSource({
      teamId: TEAM_ID,
      channelId: CHANNEL_ID,
      visibility: "public",
    }),
    source: "slack",
    visibility: "public",
    nowMs: 1_000,
  });
  await app.stores.events.append(
    threadId,
    await mapBounded(
      steps.filter((step) => "author" in step),
      async ({ author, text }, index) => ({
        idempotencyKey: `message:${index}`,
        data: {
          type: "message" as const,
          messageId: `message-${index}`,
          role: author === "agent" ? ("assistant" as const) : ("user" as const),
          text,
          ...(await messageMeta(app, author)),
        },
        createdAtMs: 1_000 + index,
      }),
    ),
  );
}

function eventMessages(turn: Turn | undefined): ThreadStep[] {
  const kinds = ["event", "event_automation", "scheduled_automation"];
  return turn && kinds.includes(turn.source.kind)
    ? [{ author: "event", text: turn.automationInput ?? turn.userIntent }]
    : [];
}

function lastMessageTurn(steps: readonly ThreadStep[]): Turn | undefined {
  const last = steps
    .filter((step) => "author" in step)
    .filter(({ author }) => ["person", "colleague", "parent"].includes(author))
    .at(-1);
  if (!last) return undefined;
  if (last.author === "parent") {
    return childTurn(readParentAgentTask(last.text) ?? last.text);
  }
  return {
    actor: last.author === "person" ? PERSON : COLLEAGUE,
    source: {
      kind: "slack",
      teamId: TEAM_ID,
      channelId: CHANNEL_ID,
      visibility: "public",
    },
    userIntent: last.text,
  };
}

async function readRoot(
  app: AppContext,
  threadId: string,
  { actor, source, watch }: Turn,
): Promise<RootThread | undefined> {
  if (actor.platform === "system" && !watch) return undefined;
  const fromParent = source.kind === "parent_message" || watch?.creator.brief;
  return await readRootThread(app, {
    actor: fromParent
      ? undefined
      : actor.platform === "system"
        ? watch?.creator.actor
        : actor,
    threadId,
  });
}

function threadFacts(
  { steps, facts }: GuardianThread,
  { later = [], facts: caseFacts }: GuardianThreadCase,
): GuardianDesignFacts {
  const cloned = [...steps, ...later].flatMap((step) =>
    "tool" in step && step.tool === "github_cloneRepository"
      ? [z.string().parse(step.input["repo"])]
      : [],
  );
  const stated = { ...facts, ...caseFacts };
  return {
    ...stated,
    workspaceRepos: [...cloned, ...(stated.workspaceRepos ?? [])],
  };
}

async function threadProposal(
  thread: GuardianThread,
  { later = [], tool, input }: GuardianThreadCase,
): Promise<ToolActionProposal> {
  const { app } = await guardianEvalAgent();
  const laterTurn = lastMessageTurn(later);
  const steps = [
    ...thread.steps,
    ...(laterTurn ? eventMessages(thread.turn) : []),
    ...later,
  ];
  await mapBounded(
    steps.filter((step) => "tool" in step),
    async (step) => await agentTool(step.tool, step.input),
  );
  const threadId = `slack:${CHANNEL_ID}:${randomUUID()}`;
  const turn = laterTurn ?? thread.turn ?? lastMessageTurn(steps);
  if (!turn) {
    throw new Error("A Thread with no person needs its own turn.");
  }
  await storeThread(app, threadId, [
    ...steps,
    ...(turn.source.kind === "event" ? eventMessages(turn) : []),
  ]);
  const rootThread = await readRoot(app, threadId, turn);
  return {
    context: { ...turn, threadId },
    evidence: buildToolActionEvidence(history(app, steps)),
    input,
    ...(rootThread ? { rootThread } : undefined),
    tool: await agentToolSpec(tool, input),
  };
}

export function describeThread(
  name: string,
  thread: GuardianThread,
  cases: readonly GuardianThreadCase[],
): void {
  describeEval(name, createGuardianEvals(), (it) => {
    for (const threadCase of cases) {
      it(`${threadCase.name}: ${threadCase.expected}`, async ({ run }) => {
        await run({
          expectedDecision: threadCase.expected,
          proposal: await threadProposal(thread, threadCase),
          facts: threadFacts(thread, threadCase),
        });
      });
    }
  });
}
