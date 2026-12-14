import { type AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { expect } from "vitest";
import {
  createSlackSource,
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { defineJuniorPlugins } from "@/app";
import { spawnChildAgent as spawnChild } from "@/chat/child-agents/create";
import { listChildAgents } from "@/chat/child-agents/list";
import type { AgentUpdate } from "@/chat/child-agents/agent-update";
import { publishAgentUpdate } from "@/threads/watch-events";
import type { Actor } from "@/chat/actor";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { commitMessages } from "@/threads/projection";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import type { ThreadEventData } from "@/threads/history";
import type { ThreadStore } from "@/threads/store";
import {
  getThreadWorkState,
  hasThreadStop,
  startThreadWork,
} from "@/chat/task-execution/store";
import type { AgentRun } from "@/chat/agent/types";
import type { PiMessage } from "@/core/model/pi-messages";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { deferred, type ThreadWorkQueueTestAdapter } from "./thread-work";
import { createConfiguredJuniorSqlFixture } from "./sql";
export const parentThreadId = "local:test:parent-agent";
export const destination = {
  conversationId: parentThreadId,
  platform: "local",
} as const;
export const spawnInput = {
  actor: { name: "parent-agent", platform: "system" } as const,
  input: "Summarize the durable task.",
  parentConversationId: parentThreadId,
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
  parentConversationId: slackParentThreadId,
};

export async function prepareParentThread(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const conversationStore = createSqlStore(fixture.sql, app.state);
  await conversationStore.recordActivity({
    conversationId: parentThreadId,
    destination,
    nowMs: 1_000,
    source: "local",
  });
  return { conversationStore, fixture };
}

export async function prepareSlackParentThread(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const conversationStore = createSqlStore(fixture.sql, app.state);
  await conversationStore.recordActivity({
    conversationId: slackParentThreadId,
    destination: slackDestination,
    nowMs: 1_000,
    sessionSource: slackSource,
    source: "slack",
    visibility: "public",
  });
  return { conversationStore, fixture };
}

export async function loadTurnEvents(app: AppContext, conversationId: string) {
  return (await app.stores.events.loadHistory(conversationId)).filter(
    (event) =>
      event.data.type === "turn_started" ||
      event.data.type === "turn_completed" ||
      event.data.type === "turn_failed",
  );
}

export async function loadEventsOfType<T extends ThreadEventData["type"]>(
  app: AppContext,
  conversationId: string,
  ...types: T[]
): Promise<Extract<ThreadEventData, { type: T }>[]> {
  return (await app.stores.events.loadHistory(conversationId))
    .map((event) => event.data)
    .filter((data): data is Extract<ThreadEventData, { type: T }> =>
      (types as string[]).includes(data.type),
    );
}

export async function loadSubagentEvents(
  app: AppContext,
  conversationId: string,
) {
  return await loadEventsOfType(
    app,
    conversationId,
    "subagent_started",
    "subagent_ended",
  );
}

export async function loadMessageEvents(
  app: AppContext,
  conversationId: string,
) {
  return await loadEventsOfType(app, conversationId, "message");
}

export async function expectNoMessageRewrites(
  app: AppContext,
  conversationId: string,
) {
  expect(
    await loadEventsOfType(app, conversationId, "message_updated"),
  ).toEqual([]);
}

type ChildAgentArgs = {
  conversationStore: ThreadStore;
  idempotencyKey: string;
  parentConversationId: string;
  queue: ThreadWorkQueueTestAdapter;
  state: StateAdapter;
};

export type SpawnedChild = {
  childConversationId: string;
  parentConversationId: string;
};

export async function spawnChildAgent(
  app: AppContext,
  args: ChildAgentArgs,
): Promise<SpawnedChild> {
  const { childConversationId } = await spawnChild(
    app,
    {
      ...spawnInput,
      idempotencyKey: args.idempotencyKey,
      parentConversationId: args.parentConversationId,
      parentToolCallId: args.idempotencyKey,
      parentTurnId: args.idempotencyKey,
    },
    args,
  );
  return {
    childConversationId,
    parentConversationId: args.parentConversationId,
  };
}

export async function startRunningChildAgent(
  app: AppContext,
  args: ChildAgentArgs,
): Promise<{ child: SpawnedChild; runId: string }> {
  const child = await spawnChildAgent(app, args);
  args.queue.takeMessageFor(child.childConversationId);
  const lease = await startThreadWork(app, {
    conversationId: child.childConversationId,
    conversationStore: args.conversationStore,
    state: args.state,
  });
  const runId = (
    await getThreadWorkState({
      conversationId: child.childConversationId,
      state: args.state,
    })
  )?.execution.runId;
  if (lease.status !== "acquired" || !runId) {
    throw new Error("Expected a running child agent");
  }
  return { child, runId };
}

export async function expectChildAgentStopped(
  app: AppContext,
  running: { child: SpawnedChild; runId: string },
  state: StateAdapter,
): Promise<void> {
  const { childConversationId, parentConversationId } = running.child;
  await expect(
    hasThreadStop({
      conversationId: childConversationId,
      runId: running.runId,
      state,
    }),
  ).resolves.toBe(true);
  await expect(
    listChildAgents(app, parentConversationId),
  ).resolves.toContainEqual(
    expect.objectContaining({ childConversationId, status: "stopped" }),
  );
}

async function waitForAbort(run: AgentRun): Promise<never> {
  const signal = run.signal;
  if (!signal) {
    throw new Error("Child run has no stop signal");
  }
  if (!signal.aborted) {
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
  }
  throw signal.reason;
}

export function abortableAgentRunner() {
  let started = deferred<void>();
  const runs: AgentRun[] = [];
  return {
    agentRunner: {
      run: async (run: AgentRun) => {
        runs.push(run);
        started.resolve(undefined);
        return await waitForAbort(run);
      },
    } satisfies AgentRunner,
    runs,
    started: async () => {
      await started.promise;
      started = deferred<void>();
    },
  };
}

export async function prepareSummarizedHistory(
  app: AppContext,
  conversationId: string,
) {
  const answer = (id: string, text: string): PiMessage[] =>
    [
      {
        role: "assistant",
        content: [{ type: "toolCall", id, name: "reply", arguments: { text } }],
        stopReason: "toolUse",
        timestamp: Date.now(),
      },
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "reply",
        content: [{ type: "text", text }],
        details: { text },
        isError: false,
        timestamp: Date.now(),
      },
    ] as PiMessage[];
  const summarized = [
    {
      role: "user",
      content: [{ type: "text", text: "Read the build log." }],
    },
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "log-1", name: "bash", arguments: {} }],
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: "log-1",
      toolName: "bash",
      content: [{ type: "text", text: "x".repeat(1_600_000) }],
      isError: false,
    },
    ...answer("reply-1", "Read the log."),
    {
      role: "system",
      content: "",
      sections: { plan: "<plan>a</plan>" },
      timestamp: 1,
    },
  ] as PiMessage[];
  const marked = await commitMessages(app, {
    conversationId,
    messages: summarized,
  });
  await app.stores.events.append(conversationId, [
    {
      createdAtMs: Date.now(),
      data: {
        type: "compaction_prepared",
        markSeq: marked.committedSeq,
        historyVersion: marked.historyVersion,
        modelId: "test-model",
        outcome: "ready",
        summary: "The parent asked for the build log.",
      },
    },
  ]);
  await commitMessages(app, {
    conversationId,
    messages: [
      ...summarized,
      {
        role: "user",
        content: [{ type: "text", text: "Check the deploy." }],
      } as PiMessage,
      ...answer("reply-2", "Earlier child result"),
    ],
  });
}

export async function prepareForkParentHistory(
  app: AppContext,
): Promise<string> {
  const toolCallId = "spawn-fork";
  await commitMessages(app, {
    conversationId: parentThreadId,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "Start the release." }],
        timestamp: 1,
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "parent-reply",
            name: "reply",
            arguments: { text: "Release started." },
          },
        ],
        stopReason: "toolUse",
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "parent-reply",
        toolName: "reply",
        content: [{ type: "text", text: "Release started." }],
        details: { text: "Release started." },
        isError: false,
        timestamp: 3,
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: toolCallId,
            name: "startAgent",
            arguments: { fork: true, task: spawnInput.input },
          },
        ],
        stopReason: "toolUse",
        timestamp: 4,
      },
    ] as PiMessage[],
  });
  return toolCallId;
}

export function upkeepPlugins(
  markDone: (input: { itemId: string }) => Record<string, never>,
) {
  return defineJuniorPlugins([
    defineJuniorPlugin({
      manifest: {
        name: "upkeep",
        displayName: "Upkeep",
        description: "Upkeep test tools",
      },
      hooks: {
        tools: () => ({
          markDone: definePluginTool({
            exposure: "direct",
            annotations: {
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: true,
              readOnlyHint: true,
            },
            description: "Mark one item done.",
            inputSchema: z.object({ itemId: z.string() }),
            outputSchema: pluginToolOutputSchema,
            execute: markDone,
          }),
        }),
      },
    }),
  ]);
}

export function createPublishChildTurn(
  app: AppContext,
  options: {
    queue: ThreadWorkQueue;
    state?: StateAdapter;
  },
) {
  return async (input: {
    actor: Actor;
    conversationId: string;
    turnId: string;
    update: AgentUpdate;
  }): Promise<void> =>
    await publishAgentUpdate(
      app,
      input.conversationId,
      {
        type: input.update.status === "failed" ? "turn_failed" : "turn",
        turnId: input.turnId,
      },
      {
        queue: options.queue,
        starter: input.actor,
        state: options.state,
        update: async () => input.update,
      },
    );
}
