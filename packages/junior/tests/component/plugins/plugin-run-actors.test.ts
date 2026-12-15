import {
  createLocalSource,
  createWebSource,
  defineJuniorPlugin,
  type Actor,
  type Destination,
} from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it } from "vitest";
import { executeAgentRun } from "@/chat/agent";
import type { AgentDurability } from "@/chat/agent/types";
import { upsertTurnRecord } from "@/chat/task-execution/turn-cursor";
import { useAppContext } from "../../fixtures/app-context";
import { mockAnthropicStream } from "../../fixtures/anthropic-stream";
import { mockEmbeddings } from "../../fixtures/retrieval-models";
import { useDatabase } from "../../fixtures/sql";

/**
 * Proves the `run.actors` runtime threading contract: plugin hooks see the
 * run actor first, and the actors of steering messages after they drain into
 * the run, without ever an unattributable steering message.
 */

// The actors that a plugin's `beforeToolExecute` saw, one entry per tool call.
const toolCalls: Array<{ actor: Actor | undefined; actors: Actor[] }> = [];

useDatabase();
// Prompt hooks embed the Turn input for recall.
beforeEach(() => {
  mockEmbeddings(() => [1, 0]);
  toolCalls.length = 0;
});

const testApp = useAppContext({
  plugins: [
    defineJuniorPlugin({
      manifest: {
        name: "actors",
        displayName: "Actors",
        description: "Records the run actors that tool hooks see",
      },
      hooks: {
        beforeToolExecute(ctx) {
          toolCalls.push({ actor: ctx.actor, actors: ctx.actors ?? [] });
        },
      },
    }),
  ],
});

const LOCAL_DESTINATION = {
  platform: "local",
  conversationId: "local:test:plugin-run-actors",
} satisfies Destination;
const LOCAL_SOURCE = createLocalSource(LOCAL_DESTINATION.conversationId);

const RUN_ACTOR = {
  platform: "local",
  userId: "local-run-actor",
  fullName: "Run Actor",
} as const;

const STEERING_ACTOR = {
  platform: "local",
  userId: "local-steering-actor",
  fullName: "Steering Actor",
} as const;

const BATCHED_ACTOR = {
  platform: "local",
  userId: "local-batched-actor",
  fullName: "Batched Actor",
} as const;

/**
 * Inject one batch of steering messages after each model call, in order:
 * first a message without a known actor, then one from `STEERING_ACTOR`.
 */
function steeringBatches(): AgentDurability["drainSteeringMessages"] {
  const batches: Array<{ authority: "instruction"; actor?: Actor }> = [
    { authority: "instruction" },
    { authority: "instruction", actor: STEERING_ACTOR },
  ];
  return async (inject) => {
    const provenance = batches.shift();
    if (provenance) {
      await inject([{ text: "steer me", provenance }]);
    }
    return [];
  };
}

describe("run actor composition", () => {
  it("shows plugin hooks the committed actors, and those that steering adds", async () => {
    const threadId = LOCAL_DESTINATION.conversationId;
    const turnId = "turn-run-actors";
    // A fresh run's committed prefix: batched input from another actor.
    await upsertTurnRecord(testApp(), {
      source: createWebSource(threadId),
      actor: RUN_ACTOR,
      conversationId: threadId,
      turnId,
      sliceId: 1,
      state: "running",
      piMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "batched ask" }],
          timestamp: 1,
        },
      ],
      trailingMessageProvenance: [
        { authority: "instruction", actor: BATCHED_ACTOR },
      ],
    });
    const systemTime = (id: string) => [
      { type: "tool_use" as const, id, name: "systemTime", input: {} },
    ];
    mockAnthropicStream(testApp().config.bot.modelId, [
      systemTime("call-1"),
      systemTime("call-2"),
      systemTime("call-3"),
      [{ type: "text", text: "Done." }],
    ]);

    await executeAgentRun(testApp(), {
      conversationId: threadId,
      turnId,
      instruction: { text: "hello" },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      actor: RUN_ACTOR,
      durability: { drainSteeringMessages: steeringBatches() },
    });

    expect(toolCalls).toEqual([
      // Before any steering.
      { actor: RUN_ACTOR, actors: [BATCHED_ACTOR, RUN_ACTOR] },
      // After a steering message without a known actor.
      { actor: RUN_ACTOR, actors: [BATCHED_ACTOR, RUN_ACTOR] },
      // After a steering message from another actor.
      { actor: RUN_ACTOR, actors: [BATCHED_ACTOR, RUN_ACTOR, STEERING_ACTOR] },
    ]);
  });
});
