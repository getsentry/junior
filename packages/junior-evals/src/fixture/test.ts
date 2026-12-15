import { test as baseTest } from "vitest";
import "vitest-evals";
import type { JuniorAppOptions } from "@/app";
import type { AppContext } from "@/app/context";
import { createTestAppContext } from "@junior-tests/fixtures/app-context";
import { runEvalWork } from "../eval-work";
import { createFixtureAgent, type FixtureAgent } from "./agent";
import { evalTurnEngine } from "./engine";
import type { RunAgent } from "./call";

export type { AppContext } from "@/app/context";
export type { CallOptions, Thread, RunAgent, TurnProgress } from "./call";
export type { Reply, ToolCall, Turn, TurnStatus } from "./results";

declare module "vitest" {
  export interface ProvidedContext {
    agentOptionsModule?: string;
  }
}

interface TestAgent {
  run: RunAgent;
  redeploy: (options?: JuniorAppOptions) => Promise<void>;
  createOtherSpace: (name: string) => Promise<{ id: string }>;
  readConversationSpace: (
    conversationId: string,
  ) => Promise<{ id: string; name: string } | null>;
}

interface AgentFixtures {
  app: AppContext;
  agent: (options?: JuniorAppOptions) => Promise<TestAgent>;
  agentOptionsModule: string | undefined;
  run: RunAgent;
}

export const test = baseTest.extend<AgentFixtures>({
  agentOptionsModule: [undefined, { injected: true }],
  // oxlint-disable-next-line no-empty-pattern -- Vitest reads the fixtures that a fixture uses from this pattern.
  app: async ({}, use) => {
    await use(
      createTestAppContext({ options: { limits: { eventWaitMs: 0 } } }),
    );
  },
  agent: async ({ agentOptionsModule, task }, use) => {
    let created: FixtureAgent | undefined;
    await use(async (options = {}) => {
      if (created) {
        throw new Error("A test has one agent; call agent() once");
      }
      const defaults: JuniorAppOptions = agentOptionsModule
        ? ((await import(agentOptionsModule)) as { default: JuniorAppOptions })
            .default
        : {};
      created = await createFixtureAgent(
        { ...defaults, ...options },
        { task },
        evalTurnEngine(),
      );
      const agent = created;
      return {
        run: (input, callOptions) =>
          runEvalWork(() => agent.run(input, callOptions)),
        redeploy: (next = {}) =>
          runEvalWork(() => agent.redeploy({ ...defaults, ...next })),
        createOtherSpace: (name) =>
          runEvalWork(() => agent.createOtherSpace(name)),
        readConversationSpace: (conversationId) =>
          runEvalWork(() => agent.readConversationSpace(conversationId)),
      };
    });
    await created?.close();
  },
  run: async ({ agent }, use) => {
    let run: RunAgent | undefined;
    await use(async (input, options) => {
      run ??= (await agent()).run;
      return await run(input, options);
    });
  },
});
