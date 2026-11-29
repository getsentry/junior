import { createWebSource } from "@sentry/junior-plugin-api";
import { getAppContext } from "@/app/context";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createLocalSource, type Destination } from "@sentry/junior-plugin-api";

/**
 * Proves the `run.actors` runtime threading contract: the live actors getter
 * passed into the plugin
 * hook runner is seeded from the run actor and grows as steering messages
 * with a resolvable actor drain into the run, without ever including an
 * unattributable steering message.
 */

const originalStateAdapter = process.env["JUNIOR_STATE_ADAPTER"];
process.env["JUNIOR_STATE_ADAPTER"] = "memory";

const { captured } = vi.hoisted(() => ({
  captured: {
    actorsGetter: undefined as (() => unknown[]) | undefined,
    runActor: undefined as unknown,
  },
}));

vi.mock("@earendil-works/pi-agent-core", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@earendil-works/pi-agent-core")>();
  class MockAgent {
    state: {
      messages: unknown[];
      model: unknown;
      systemPrompt: string;
      tools: unknown[];
    };
    private prepareNextTurn?:
      | ((context?: unknown) => Promise<unknown> | unknown)
      | undefined;
    private listeners: Array<(event: unknown) => unknown> = [];

    constructor(input: {
      prepareNextTurn?: () => Promise<unknown> | unknown;
      prepareNextTurnWithContext?: (
        context: unknown,
      ) => Promise<unknown> | unknown;
      initialState: {
        model: unknown;
        systemPrompt: string;
        tools: unknown[];
      };
    }) {
      this.state = {
        // Pi puts the leading system message there, like the real Agent.
        messages: [
          {
            role: "system",
            content: input.initialState.systemPrompt,
            timestamp: 0,
          },
        ],
        model: input.initialState.model,
        systemPrompt: input.initialState.systemPrompt,
        tools: input.initialState.tools,
      };
      this.prepareNextTurn =
        input.prepareNextTurnWithContext ?? input.prepareNextTurn;
    }

    subscribe(listener: (event: unknown) => unknown) {
      this.listeners.push(listener);
      return () => undefined;
    }

    abort() {}

    async continue() {
      this.state.messages.push({
        role: "assistant",
        content: [{ type: "text", text: "Continued." }],
        stopReason: "stop",
      });
      return {};
    }

    async prompt(message: unknown) {
      this.state.messages.push(message);
      // Like Pi 0.85.1: `turn_end` listeners, then the next-turn hook before
      // the next model call.
      for (const listener of this.listeners) {
        await listener({ type: "turn_end", message, toolResults: [] });
      }
      await this.prepareNextTurn?.({
        context: { messages: this.state.messages },
      });
      this.state.messages.push({
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        stopReason: "stop",
      });
      return {};
    }

    steer(message: unknown) {
      this.state.messages.push(message);
    }
  }

  return { ...actual, Agent: MockAgent };
});

vi.mock("@/chat/pi/client", () => ({
  GEN_AI_PROVIDER_NAME: "vercel-ai-gateway",
  GEN_AI_SERVER_ADDRESS: "ai-gateway.vercel.sh",
  GEN_AI_SERVER_PORT: 443,
  completeObject: async () => ({
    object: {
      reasoning_level: "medium",
      profile: "standard",
      confidence: 1,
      reason: "test-router",
    },
  }),
  getGatewayApiKey: () => "test-gateway-key",
}));

vi.mock("@/chat/pi/gateway-models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/pi/gateway-models")>()),
  resolveGatewayModel: (modelId: string) => ({ id: modelId }),
}));

vi.mock("@/chat/plugins/hooks/runner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/chat/plugins/hooks/runner")>();
  return {
    ...actual,
    createPluginHookRunner: (
      app: Parameters<typeof actual.createPluginHookRunner>[0],
      input: Parameters<typeof actual.createPluginHookRunner>[1] = {},
    ) => {
      captured.actorsGetter = input.actors as (() => unknown[]) | undefined;
      captured.runActor = input.actor;
      return actual.createPluginHookRunner(app, input);
    },
  };
});

import { executeAgentRun } from "@/chat/agent";
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { upsertTurnRecord } from "@/chat/task-execution/turn-cursor";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

useAppContext();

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

describe("run actor composition", () => {
  afterEach(async () => {
    await disconnectStateAdapter();
  });

  afterAll(() => {
    if (originalStateAdapter === undefined) {
      delete process.env["JUNIOR_STATE_ADAPTER"];
    } else {
      process.env["JUNIOR_STATE_ADAPTER"] = originalStateAdapter;
    }
  });

  it("seeds the live actors getter with the run actor and grows it as steering drains", async () => {
    await executeAgentRun(getAppContext(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-run-actors",
      instruction: {
        text: "hello",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      actor: RUN_ACTOR,
      durability: {
        drainSteeringMessages: async (inject) => {
          await inject([
            {
              text: "steer me",
              provenance: { authority: "instruction", actor: STEERING_ACTOR },
            },
          ]);
          return [];
        },
      },
    });

    expect(captured.runActor).toEqual(RUN_ACTOR);
    expect(captured.actorsGetter?.()).toEqual([RUN_ACTOR, STEERING_ACTOR]);
  });

  it("seeds the live actors getter from a fresh run's committed prefix", async () => {
    const conversationId = LOCAL_DESTINATION.conversationId;
    const sessionId = "turn-run-actors-batched";

    await upsertTurnRecord(getAppContext(), {
      source: createWebSource(conversationId),
      actor: RUN_ACTOR,
      conversationId,
      turnId: sessionId,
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

    await executeAgentRun(getAppContext(), {
      conversationId,
      turnId: sessionId,
      instruction: { text: "hello" },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      actor: RUN_ACTOR,
    });

    expect(captured.runActor).toEqual(RUN_ACTOR);
    expect(captured.actorsGetter?.()).toEqual([BATCHED_ACTOR, RUN_ACTOR]);
  });

  it("does not credit an unresolvable steering actor", async () => {
    await executeAgentRun(getAppContext(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-run-actors-unresolved",
      instruction: {
        text: "hello",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      actor: RUN_ACTOR,
      durability: {
        drainSteeringMessages: async (inject) => {
          await inject([
            { text: "steer me", provenance: { authority: "instruction" } },
          ]);
          return [];
        },
      },
    });

    expect(captured.actorsGetter?.()).toEqual([RUN_ACTOR]);
  });
});
