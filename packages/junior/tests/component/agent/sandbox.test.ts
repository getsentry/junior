import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SandboxOptions } from "@/chat/sandbox/sandbox";

const {
  captureRepositoryInstructionsMock,
  createSandboxMock,
  executeSandboxToolMock,
  executeCustomCommandMock,
  writeGeneratedFilesMock,
} = vi.hoisted(() => ({
  captureRepositoryInstructionsMock: vi.fn(),
  createSandboxMock: vi.fn(),
  executeSandboxToolMock: vi.fn(),
  executeCustomCommandMock: vi.fn(),
  writeGeneratedFilesMock: vi.fn(),
}));

vi.mock("@/chat/sandbox/sandbox", () => ({
  createSandbox: createSandboxMock,
}));

vi.mock("@/chat/capabilities/jr-rpc-command", () => ({
  maybeExecuteJrRpcCustomCommand: executeCustomCommandMock,
}));

vi.mock("@/chat/sandbox/generated-files", () => ({
  writeSandboxGeneratedFiles: writeGeneratedFilesMock,
}));

import {
  createAgentSandbox,
  createPluginToolSandbox,
  type AgentSandboxOptions,
} from "@/chat/agent/sandbox";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";

const testApp = useAppContext();

const workspace = {
  readFileToBuffer: vi.fn(),
  runCommand: vi.fn(),
  writeFiles: vi.fn(),
};

function options(
  overrides: Partial<AgentSandboxOptions> = {},
): AgentSandboxOptions {
  return {
    skills: [],
    traceContext: {},
    prepareSandbox: vi.fn(),
    onSandboxRefChanged: vi.fn(),
    ...overrides,
  };
}

describe("createAgentSandbox", () => {
  let capturedOptions: SandboxOptions;

  beforeEach(() => {
    vi.clearAllMocks();
    createSandboxMock.mockImplementation(
      (_app: unknown, input: SandboxOptions) => {
        capturedOptions = input;
        return {
          captureRepositoryInstructions: captureRepositoryInstructionsMock,
          workspace,
          sandboxRef: () => input.sandboxRef,
          close: vi.fn(),
          tools: {
            supports: () => true,
            execute: executeSandboxToolMock,
          },
        };
      },
    );
    captureRepositoryInstructionsMock.mockResolvedValue(undefined);
    executeCustomCommandMock.mockResolvedValue({ handled: false });
  });

  it("propagates repository instruction capture failures", async () => {
    const failure = new Error("repository instructions unavailable");
    captureRepositoryInstructionsMock.mockRejectedValue(failure);

    const sandbox = createAgentSandbox(testApp(), options());

    await expect(sandbox.captureRepositoryInstructions()).rejects.toBe(failure);
  });

  it("returns the preparing message to plugin bash callers", async () => {
    executeSandboxToolMock.mockResolvedValue({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "building",
            workspace: "sentry-docs",
            message:
              "The sentry-docs workspace is still preparing its sandbox. Wait for that preparation to finish, then try again.",
          }),
        },
      ],
      details: {
        status: "building",
        workspace: "sentry-docs",
        message:
          "The sentry-docs workspace is still preparing its sandbox. Wait for that preparation to finish, then try again.",
      },
    });
    const handleAuthSignal = vi.fn();
    const agentSandbox = createAgentSandbox(testApp(), options());
    const pluginSandbox = createPluginToolSandbox(agentSandbox, {
      handleAuthSignal,
    });

    await expect(
      pluginSandbox.run({
        cmd: "pwd",
        cwd: "/vercel/sandbox",
      }),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr:
        "The sentry-docs workspace is still preparing its sandbox. Wait for that preparation to finish, then try again.",
    });
    expect(handleAuthSignal).toHaveBeenCalledWith(
      expect.objectContaining({ status: "building" }),
    );
  });

  it("routes plugin commands through sandbox auth and cancellation", async () => {
    const controller = new AbortController();
    const authRequired = {
      provider: "github",
      kind: "auth_required",
    };
    executeSandboxToolMock.mockResolvedValue({
      content: [{ type: "text", text: "clone failed" }],
      details: {
        exit_code: 1,
        stdout: "",
        stderr: "authentication required",
        auth_required: authRequired,
      },
    });
    const handleAuthSignal = vi
      .fn()
      .mockRejectedValue(new Error("authorization paused"));
    const agentSandbox = createAgentSandbox(testApp(), options());
    const pluginSandbox = createPluginToolSandbox(agentSandbox, {
      handleAuthSignal,
    });

    await expect(
      pluginSandbox.run({
        cmd: "git",
        args: ["clone", "https://github.com/getsentry/junior.git"],
        cwd: "/vercel/sandbox",
        signal: controller.signal,
      }),
    ).rejects.toThrow("authorization paused");

    expect(executeSandboxToolMock).toHaveBeenCalledWith({
      toolName: "bash",
      input: {
        command: "'git' 'clone' 'https://github.com/getsentry/junior.git'",
        cwd: "/vercel/sandbox",
      },
      signal: controller.signal,
    });
    expect(handleAuthSignal).toHaveBeenCalledWith(
      expect.objectContaining({ auth_required: authRequired }),
    );
  });

  it("updates the run reference before awaiting durable persistence", async () => {
    const callOrder: string[] = [];
    createAgentSandbox(
      testApp(),
      options({
        onSandboxRefChanged: () => {
          callOrder.push("run");
        },
        persistSandboxRef: async () => {
          callOrder.push("durable");
        },
      }),
    );

    await capturedOptions.onSandboxRefChanged?.({ id: "sandbox-1" });

    expect(callOrder).toEqual(["run", "durable"]);
  });

  it("gives the sandbox the reference files of the app home", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "junior-home-"));
    onTestFinished(() => fs.rm(home, { recursive: true, force: true }));
    await fs.writeFile(path.join(home, "SOUL.md"), "soul");
    await fs.writeFile(path.join(home, "reference.md"), "reference");

    createAgentSandbox(createTestAppContext({ paths: { home } }), options());

    expect(capturedOptions.referenceFiles).toEqual([
      path.join(home, "reference.md"),
    ]);
  });

  it("handles jr-rpc commands without touching the provider sandbox", async () => {
    executeCustomCommandMock.mockResolvedValue({
      handled: true,
      result: {
        ok: true,
        command: "jr-rpc config get github.repo",
        cwd: "/",
        exit_code: 0,
        signal: null,
        timed_out: false,
        stdout: "getsentry/junior\n",
        stderr: "",
        stdout_truncated: false,
        stderr_truncated: false,
      },
    });
    const sandbox = createAgentSandbox(testApp(), options());

    const result = await sandbox.tools.execute({
      toolName: "bash",
      input: { command: "jr-rpc config get github.repo" },
    });

    expect(executeSandboxToolMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ details: { exit_code: 0 } });
  });

  it("forwards ordinary tools and generated artifacts", async () => {
    executeSandboxToolMock.mockResolvedValue({ cwd: "/workspace" });
    writeGeneratedFilesMock.mockResolvedValue([{ path: "/tmp/file.txt" }]);
    const sandbox = createAgentSandbox(testApp(), options());
    const call = { toolName: "bash", input: { command: "pwd" } };

    await expect(sandbox.tools.execute(call)).resolves.toEqual({
      cwd: "/workspace",
    });
    await expect(sandbox.writeGeneratedFiles([])).resolves.toEqual([
      { path: "/tmp/file.txt" },
    ]);

    expect(executeSandboxToolMock).toHaveBeenCalledWith(call);
    expect(writeGeneratedFilesMock).toHaveBeenCalledWith(workspace, []);
  });

  it("restores artifacts after preparation and adds the save note to results", async () => {
    const calls: string[] = [];
    const artifacts = {
      restore: vi.fn(async () => {
        calls.push("restore");
      }),
      afterToolCall: vi.fn(async () => "not saved"),
    };
    executeSandboxToolMock.mockResolvedValue({
      content: [{ type: "text", text: "{}" }],
      details: { exit_code: 0 },
    });
    const sandbox = createAgentSandbox(
      testApp(),
      options({
        artifacts,
        prepareSandbox: async () => {
          calls.push("prepare");
        },
      }),
    );

    await capturedOptions.prepare?.(workspace);
    const result = await sandbox.tools.execute({
      toolName: "bash",
      input: { command: "touch artifacts/a" },
    });

    expect(calls).toEqual(["prepare", "restore"]);
    expect(artifacts.afterToolCall).toHaveBeenCalledWith("bash", workspace);
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({ artifacts_note: "not saved", exit_code: 0 }),
        },
      ],
      details: { artifacts_note: "not saved", exit_code: 0 },
    });
  });
});
