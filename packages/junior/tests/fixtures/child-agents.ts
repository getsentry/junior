/** Shared parent Conversation setup for child agent integration tests. */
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
import { publishAgentUpdate } from "@/chat/conversations/watch-events";
import type { Actor } from "@/chat/actor";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { commitMessages } from "@/chat/conversations/projection";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import type { ConversationEventData } from "@/chat/conversations/history";
import type { ConversationStore } from "@/chat/conversations/store";
import {
  getConversationWorkState,
  hasConversationStop,
  startConversationWork,
} from "@/chat/task-execution/store";
import type { AgentRun } from "@/chat/agent/types";
import type { PiMessage } from "@/core/model/pi-messages";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import {
  deferred,
  type ConversationWorkQueueTestAdapter,
} from "./conversation-work";
import { createConfiguredJuniorSqlFixture } from "./sql";
export const parentConversationId = "local:test:parent-agent";
export const destination = {
  conversationId: parentConversationId,
  platform: "local",
} as const;
export const spawnInput = {
  actor: { name: "parent-agent", platform: "system" } as const,
  input: "Summarize the durable task.",
  parentConversationId,
  reasoningLevel: "medium" as const,
};
export const slackParentConversationId = "slack:C123:1712345.0001";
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
  parentConversationId: slackParentConversationId,
};

export async function prepareParentConversation(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const conversationStore = createSqlStore(fixture.sql, app.state);
  await conversationStore.recordActivity({
    conversationId: parentConversationId,
    destination,
    nowMs: 1_000,
    source: "local",
  });
  return { conversationStore, fixture };
}

export async function prepareSlackParentConversation(app: AppContext) {
  const fixture = createConfiguredJuniorSqlFixture(app);
  await migrateSchema(fixture.sql);
  const conversationStore = createSqlStore(fixture.sql, app.state);
  await conversationStore.recordActivity({
    conversationId: slackParentConversationId,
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

/** Load the history event data of the given types, in order. */
export async function loadEventsOfType<T extends ConversationEventData["type"]>(
  app: AppContext,
  conversationId: string,
  ...types: T[]
): Promise<Extract<ConversationEventData, { type: T }>[]> {
  return (await app.stores.events.loadHistory(conversationId))
    .map((event) => event.data)
    .filter((data): data is Extract<ConversationEventData, { type: T }> =>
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

/** Assert that the Conversation never rewrote a stored Message. */
export async function expectNoMessageRewrites(
  app: AppContext,
  conversationId: string,
) {
  expect(
    await loadEventsOfType(app, conversationId, "message_updated"),
  ).toEqual([]);
}

type ChildAgentArgs = {
  conversationStore: ConversationStore;
  idempotencyKey: string;
  parentConversationId: string;
  queue: ConversationWorkQueueTestAdapter;
  state: StateAdapter;
};

/** One child agent and the parent that spawned it. */
export type SpawnedChild = {
  childConversationId: string;
  parentConversationId: string;
};

/** Spawn a child agent as `startAgent` does. */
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

/**
 * Start a child agent of a parent and hold its work lease, like a child
 * worker whose run has not finished.
 */
export async function startRunningChildAgent(
  app: AppContext,
  args: ChildAgentArgs,
): Promise<{ child: SpawnedChild; runId: string }> {
  const child = await spawnChildAgent(app, args);
  // The child worker took its wake, so a queue drain does not run it.
  args.queue.takeMessageFor(child.childConversationId);
  const lease = await startConversationWork(app, {
    conversationId: child.childConversationId,
    conversationStore: args.conversationStore,
    state: args.state,
  });
  const runId = (
    await getConversationWorkState({
      conversationId: child.childConversationId,
      state: args.state,
    })
  )?.execution.runId;
  if (lease.status !== "acquired" || !runId) {
    throw new Error("Expected a running child agent");
  }
  return { child, runId };
}

/** Expect a stop of the parent to have stopped its running child agent. */
export async function expectChildAgentStopped(
  app: AppContext,
  running: { child: SpawnedChild; runId: string },
  state: StateAdapter,
): Promise<void> {
  const { childConversationId, parentConversationId } = running.child;
  // The child worker sees this request and aborts its run.
  await expect(
    hasConversationStop({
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

/** Wait until the run is aborted, then fail like an aborted agent run. */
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

/** Run each child until a stop aborts it, and report when it starts. */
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
    /** Wait for the next run to start. */
    started: async () => {
      await started.promise;
      started = deferred<void>();
    },
  };
}

/**
 * Commit earlier Turns of a child, a ready summary up to the first one, and
 * enough history that the next Turn swaps the summary in at its start.
 */
export async function prepareSummarizedHistory(
  app: AppContext,
  conversationId: string,
) {
  // The answers are as new as the next Turn, so only their seqs leave them
  // out of it.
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
      // Above the compaction threshold of the default context window.
      content: [{ type: "text", text: "x".repeat(1_600_000) }],
      isError: false,
    },
    ...answer("reply-1", "Read the log."),
    // Folds into a system message that, like the summary, takes the seq of
    // the swap. Kept messages keep their own seqs.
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

/**
 * Commit parent history with an earlier `reply` and the `startAgent` call of
 * a fork. Returns the id of that call.
 */
export async function prepareForkParentHistory(
  app: AppContext,
): Promise<string> {
  const toolCallId = "spawn-fork";
  await commitMessages(app, {
    conversationId: parentConversationId,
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

/** Plugins with one read-only tool, `upkeep_markDone`, for child agents. */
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
            // Read-only, so action review does not run, also in a child
            // agent.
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

/**
 * Send the agent update of one child Turn to its starter and Watches, as
 * the end of the Turn does.
 */
export function createPublishChildTurn(
  app: AppContext,
  options: {
    queue: ConversationWorkQueue;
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
