import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { runChat, type ChatIo } from "@/cli/chat";
import { connectedRedisState, redisStateKey } from "@/chat/state/adapter";
import { createTestAppContext } from "../fixtures/app-context";
import {
  installGateway,
  messageTexts,
  type AgentPrompt,
} from "../fixtures/ai-gateway";

const ORIGINAL_CWD = process.cwd();
// Nothing listens here, so a run that picks Redis never connects.
const UNREACHABLE_REDIS_URL = "redis://127.0.0.1:1";

function captureIo(overrides: Partial<ChatIo> = {}) {
  const errors: string[] = [];
  const output: string[] = [];
  const io: ChatIo = {
    error: (line) => {
      errors.push(line);
    },
    input: process.stdin,
    output: process.stdout,
    write: (text) => {
      output.push(text);
    },
    ...overrides,
  };
  return { errors, io, output };
}

function instruction(prompt: AgentPrompt | undefined): string | undefined {
  return prompt
    ? messageTexts(prompt)
        .filter((text) => text.startsWith("<current-instruction>"))
        .at(-1)
    : undefined;
}

/** Run interactive chat, sending each line once readline asks for it. */
async function runInteractive(lines: string[]) {
  const input = new PassThrough();
  // Readline asks again only after the Turn ends, so wait for the prompt
  // itself, not for a fixed time.
  const prompts = new EventEmitter();
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (String(chunk).includes("junior> ")) prompts.emit("prompt");
      callback();
    },
  });
  const captured = captureIo({ input, output });
  let asked = once(prompts, "prompt");
  const pending = runChat([], captured.io);
  for (const line of [...lines, "/exit"]) {
    const exited = await Promise.race([
      asked.then(() => false),
      pending.then(() => true),
    ]);
    if (exited) throw new Error(`chat exited before it asked for "${line}"`);
    asked = once(prompts, "prompt");
    input.write(`${line}\n`);
  }
  input.end();
  return { ...captured, code: await pending };
}

/** A plugin module whose plugin adds `text` to each user prompt. */
function promptPluginModule(name: string, text: string): string {
  return `export const plugins = {
  packageNames: [],
  registrations: [
    {
      manifest: { name: "${name}", displayName: "${name}", description: "${name}" },
      hooks: { userPrompt: () => [{ text: "${text}" }] },
    },
  ],
};
`;
}

describe("local chat CLI", { timeout: 30_000 }, () => {
  it("prints a prompt reply and exits 0", async () => {
    const model = await installGateway();
    model.reply("hello local");
    const { errors, io, output } = captureIo();

    expect(await runChat(["-p", "explain", "--flag"], io)).toBe(0);

    expect(output).toEqual(["hello local\n"]);
    expect(errors).toEqual([]);
    expect(instruction(model.agentPrompts()[0])).toContain("explain --flag");
    expect(messageTexts(model.agentPrompts()[0]!).join("\n")).toContain(
      "user_id: local-cli",
    );
  });

  it("prints tool results on the status stream", async () => {
    const model = await installGateway();
    model.reply(
      {
        text: "",
        toolCalls: [
          { name: "systemTime", arguments: {} },
          { name: "systemTime", arguments: { timezone: "Not/AZone" } },
        ],
      },
      "done",
    );
    const { errors, io, output } = captureIo();

    expect(await runChat(["-p", "what time is it"], io)).toBe(0);

    // The two calls run in parallel, so they can finish in either order.
    expect([...errors].sort()).toEqual([
      "tool: systemTime error timezone must be a valid IANA time zone.",
      expect.stringMatching(/^tool: systemTime ok \{"unix_ms":\d+,/),
    ]);
    expect(output).toEqual(["done\n"]);
  });

  it("returns 1 after it prints a failed prompt reply", async () => {
    const model = await installGateway();
    model.reply({ text: "", error: { status: 400, message: "Invalid" } });
    const { io, output } = captureIo();

    expect(await runChat(["-p", "hello"], io)).toBe(1);

    expect(output).toEqual([expect.stringContaining("rejected this request")]);
  });

  it("returns 1 when it cannot write the reply", async () => {
    const model = await installGateway();
    model.reply("hello");
    const { errors, io } = captureIo({
      write: () => {
        throw new Error("stdout closed");
      },
    });

    expect(await runChat(["-p", "hello"], io)).toBe(1);

    expect(errors).toEqual(["stdout closed"]);
  });

  it("starts a new conversation for each prompt run", async () => {
    const model = await installGateway();
    model.reply("first reply", "second reply");
    const { io } = captureIo();

    expect(await runChat(["-p", "first"], io)).toBe(0);
    expect(await runChat(["-p", "second"], io)).toBe(0);

    const second = messageTexts(model.agentPrompts()[1]!).join("\n");
    expect(second).toContain("second");
    expect(second).not.toContain("first");
  });

  it.each([
    ["prompt", async () => await runChat(["-p", "hello"], captureIo().io)],
    ["interactive", async () => (await runInteractive(["hello"])).code],
  ])(
    "uses memory state in %s mode when REDIS_URL is set",
    async (_mode, run) => {
      const model = await installGateway();
      model.reply("hello");
      vi.stubEnv("JUNIOR_STATE_ADAPTER", undefined);
      vi.stubEnv("REDIS_URL", UNREACHABLE_REDIS_URL);

      expect(await run()).toBe(0);
      expect(model.agentRequests()).toBe(1);
    },
  );

  it("keeps an explicit JUNIOR_STATE_ADAPTER", async () => {
    const model = await installGateway();
    model.reply("hello");
    const keyPrefix = `junior_test_${randomUUID()}`;
    vi.stubEnv("JUNIOR_STATE_ADAPTER", "redis");
    // CI runs Redis at REDIS_URL. Locally, compose.yaml runs it on port 6382.
    vi.stubEnv(
      "REDIS_URL",
      process.env["REDIS_URL"]?.trim() || "redis://localhost:6382",
    );
    vi.stubEnv("JUNIOR_STATE_KEY_PREFIX", keyPrefix);

    expect(await runChat(["-p", "hello"], captureIo().io)).toBe(0);

    // The run closed its own state, so only Redis still has its keys.
    const redis = await connectedRedisState(createTestAppContext().state);
    await expect(
      redis!.adapter.getClient().keys(`${redisStateKey(keyPrefix, "")}*`),
    ).resolves.not.toEqual([]);
  });

  it("loads the TypeScript app plugin module before the JavaScript one", async () => {
    const model = await installGateway();
    model.reply("hello");
    const tempDir = mkdtempSync(path.join(tmpdir(), "junior-chat-plugins-"));
    writeFileSync(
      path.join(tempDir, "plugins.js"),
      promptPluginModule("javascript-plugin", "from javascript"),
    );
    writeFileSync(
      path.join(tempDir, "plugins.ts"),
      promptPluginModule("typescript-plugin", "from typescript"),
    );
    process.chdir(tempDir);

    try {
      expect(await runChat(["-p", "hello"], captureIo().io)).toBe(0);
    } finally {
      process.chdir(ORIGINAL_CWD);
      rmSync(tempDir, { force: true, recursive: true });
    }

    const prompt = messageTexts(model.agentPrompts()[0]!).join("\n");
    expect(prompt).toContain("from typescript");
    expect(prompt).not.toContain("from javascript");
  });

  it("keeps one conversation across interactive messages after a failed turn", async () => {
    const model = await installGateway();
    model.reply(
      "first reply",
      { text: "", error: { status: 400, message: "Invalid" } },
      "third reply",
    );

    const { code, output } = await runInteractive(["first", "second", "third"]);

    expect(code).toBe(0);
    expect(output).toEqual([
      "first reply\n",
      expect.stringContaining("rejected this request"),
      "third reply\n",
    ]);
    const third = messageTexts(model.agentPrompts()[2]!).join("\n");
    expect(third).toContain("first reply");
    expect(instruction(model.agentPrompts()[2])).toContain("third");
  });
});
