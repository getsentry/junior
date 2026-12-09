import {
  EgressPolicyDenied,
  type PluginDecider,
  type PluginState,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import {
  checkEgress,
  forgetReads,
  recordRead,
  withRead,
  type EgressWrite,
} from "../src/index";

const CONVERSATION_ID = "slack:C1:1.0";

function memoryState(): PluginState {
  const values = new Map<string, unknown>();
  return {
    async delete(key) {
      values.delete(key);
    },
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
      values.set(key, value);
    },
    async setIfNotExists(key, value) {
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
    async withLock(_key, _ttlMs, callback) {
      return { acquired: true, value: await callback() };
    },
  };
}

function decider(answer: string | Error, states: string[] = []): PluginDecider {
  return {
    async decide(input) {
      states.push(input.state);
      if (answer instanceof Error) throw answer;
      return { choice: answer as keyof typeof input.criteria };
    },
  };
}

async function read(state: PluginState, text: string, tool = "bash") {
  await recordRead(state, CONVERSATION_ID, { text, tool });
}

async function write(
  state: PluginState,
  input: {
    access?: "read" | "write";
    bodyText?: string;
    bodyTruncated?: boolean;
    decider: PluginDecider;
  },
) {
  const egress: EgressWrite = {
    method: "POST",
    provider: "github",
    url: "https://api.github.com/repos/getsentry/junior/issues",
  };
  if (input.bodyText !== undefined) egress.bodyText = input.bodyText;
  if (input.bodyTruncated) egress.bodyTruncated = true;
  await checkEgress({
    access: input.access ?? "write",
    conversationId: CONVERSATION_ID,
    decider: input.decider,
    state,
    write: egress,
  });
}

describe("exposure scan", () => {
  it("checks a write against the Conversation's reads and blocks one that exposes them", async () => {
    const state = memoryState();
    await read(state, "Acme Corp ARR: $1.2M", "mcp__hex__run_query");
    const states: string[] = [];

    await expect(
      write(state, {
        bodyText: "Acme pays $1.2M a year",
        decider: decider("exposes", states),
      }),
    ).rejects.toBeInstanceOf(EgressPolicyDenied);
    await write(state, {
      bodyText: "Fix the flaky test",
      decider: decider("safe", states),
    });

    expect(states[0]).toBe(
      "Destination: POST https://api.github.com/repos/getsentry/junior/issues (github)\n\nWrite body:\nAcme pays $1.2M a year\n\nReads:\n--- read from mcp__hex__run_query ---\nAcme Corp ARR: $1.2M",
    );
    expect(states).toHaveLength(2);
  });

  it("does not check reads, or writes in a Conversation with no reads", async () => {
    const state = memoryState();
    const states: string[] = [];

    await write(state, { bodyText: "hi", decider: decider("exposes", states) });
    await read(state, "customer list");
    await write(state, {
      access: "read",
      decider: decider("exposes", states),
    });

    expect(states).toEqual([]);
  });

  it("reads the whole body, and blocks a body it cannot read in full", async () => {
    const state = memoryState();
    await read(state, "customer list");
    const states: string[] = [];
    const body = `${"a".repeat(40_000)}Acme pays $1.2M a year`;

    await write(state, { bodyText: body, decider: decider("safe", states) });
    await expect(
      write(state, {
        bodyText: "hi",
        bodyTruncated: true,
        decider: decider("safe", states),
      }),
    ).rejects.toThrow("too large for the exposure scan");

    expect(states).toHaveLength(1);
    expect(states[0]).toContain("Acme pays $1.2M a year");
  });

  it("blocks the write when the scan fails", async () => {
    const state = memoryState();
    await read(state, "customer list");

    await expect(
      write(state, { bodyText: "hi", decider: decider(new Error("down")) }),
    ).rejects.toThrow("the exposure scan failed");
  });

  it("forgets the reads of a purged Conversation", async () => {
    const state = memoryState();
    await read(state, "customer list");
    await forgetReads(state, [CONVERSATION_ID]);
    const states: string[] = [];

    await write(state, { bodyText: "hi", decider: decider("exposes", states) });

    expect(states).toEqual([]);
  });
});

describe("withRead", () => {
  it("keeps the newest reads within the total, and cuts a long read", () => {
    let reads = withRead([], { text: "a".repeat(20_000), tool: "first" });
    expect(reads[0]?.text.length).toBeLessThan(20_000);

    reads = withRead(reads, { text: "b".repeat(8_000), tool: "second" });
    reads = withRead(reads, { text: "c".repeat(8_000), tool: "third" });
    reads = withRead(reads, { text: "d".repeat(8_000), tool: "fourth" });
    reads = withRead(reads, { text: "e".repeat(8_000), tool: "fifth" });

    expect(reads.map((item) => item.tool)).toEqual([
      "second",
      "third",
      "fourth",
      "fifth",
    ]);
  });
});
