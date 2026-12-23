import { type AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { expect } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { spawnChildAgent as spawnChild } from "@/chat/child-agents/create";
import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import { publishAgentUpdate } from "@/threads/actions/publish-agent-update";
import type { Actor } from "@/chat/actor";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import type { ThreadEventData } from "@/threads/history";
import type { ThreadStore } from "@/threads/store";
import { coreTurnInbox } from "@/turn-steps/ingress";
import { createConfiguredJuniorSqlFixture } from "./sql";

export const parentThreadId = "local:test:parent-agent";
export const destination = {
  threadId: parentThreadId,
  platform: "local",
} as const;
export const spawnInput = {
  actor: { name: "parent-agent", platform: "system" } as const,
  input: "Summarize the durable task.",
  parentThreadId,
  reasoningLevel: "medium" as const,
};
export const slackParentThreadId = "slack:C123:1712345.0001";
export const slackDestination = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;
const slackSource = createSlackSource({
  channelId: "C123",
  teamId: "T123",
  threadTs: "1712345.0001",
  visibility: "public",
});
export const slackSpawnInput = {
  ...spawnInput,
  actor: {
    platform: "slack",
    teamId: "T123",
    userId: "U123",
  } as const,
  parentThreadId: slackParentThreadId,
};

export async function prepareParentThread(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const threadStore = createSqlStore(fixture.sql, app.state);
  await threadStore.recordActivity({
    threadId: parentThreadId,
    destination,
    nowMs: 1_000,
    source: "local",
  });
  return { threadStore, fixture };
}

export async function prepareSlackParentThread(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const threadStore = createSqlStore(fixture.sql, app.state);
  await threadStore.recordActivity({
    threadId: slackParentThreadId,
    destination: slackDestination,
    nowMs: 1_000,
    sessionSource: slackSource,
    source: "slack",
    visibility: "public",
  });
  return { threadStore, fixture };
}

export async function loadTurnEvents(app: AppContext, threadId: string) {
  return (await app.stores.events.loadHistory(threadId)).filter(
    (event) =>
      event.data.type === "turn_started" ||
      event.data.type === "turn_completed" ||
      event.data.type === "turn_failed",
  );
}

export async function loadEventsOfType<T extends ThreadEventData["type"]>(
  app: AppContext,
  threadId: string,
  ...types: T[]
): Promise<Extract<ThreadEventData, { type: T }>[]> {
  return (await app.stores.events.loadHistory(threadId))
    .map((event) => event.data)
    .filter((data): data is Extract<ThreadEventData, { type: T }> =>
      (types as string[]).includes(data.type),
    );
}

export async function loadSubagentEvents(app: AppContext, threadId: string) {
  return await loadEventsOfType(
    app,
    threadId,
    "subagent_started",
    "subagent_ended",
  );
}

export async function loadMessageEvents(app: AppContext, threadId: string) {
  return await loadEventsOfType(app, threadId, "message");
}

export async function expectNoMessageRewrites(
  app: AppContext,
  threadId: string,
) {
  expect(await loadEventsOfType(app, threadId, "message_updated")).toEqual([]);
}

type ChildAgentArgs = {
  threadStore: ThreadStore;
  idempotencyKey: string;
  parentThreadId: string;
  state: StateAdapter;
};

export type SpawnedChild = {
  childThreadId: string;
  parentThreadId: string;
};

export async function spawnChildAgent(
  app: AppContext,
  args: ChildAgentArgs,
): Promise<SpawnedChild> {
  const { childThreadId } = await spawnChild(
    app,
    {
      ...spawnInput,
      idempotencyKey: args.idempotencyKey,
      parentThreadId: args.parentThreadId,
      parentToolCallId: args.idempotencyKey,
      parentTurnId: args.idempotencyKey,
    },
    { ...args, turnInbox: coreTurnInbox(app) },
  );
  return {
    childThreadId,
    parentThreadId: args.parentThreadId,
  };
}

export function createPublishChildTurn(
  app: AppContext,
  options: { state?: StateAdapter } = {},
) {
  return async (input: {
    actor: Actor;
    threadId: string;
    turnId: string;
    update: AgentUpdate;
  }): Promise<void> =>
    await publishAgentUpdate(
      app,
      input.threadId,
      {
        type: input.update.status === "failed" ? "turn_failed" : "turn",
        turnId: input.turnId,
      },
      {
        starter: input.actor,
        state: options.state,
        update: async () => input.update,
      },
    );
}
