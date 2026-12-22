import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  describe,
  expect,
  it,
  type MockInstance,
  onTestFinished,
  vi,
} from "vitest";
import {
  createAgentSandbox,
  createPluginToolSandbox,
  type AgentSandboxOptions,
} from "@/chat/agent/sandbox";
import { SANDBOX_DATA_ROOT } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { Workspace } from "@/workspaces/types";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import { createInProcessQueue } from "../../fixtures/in-process-queue";
import {
  createLocalSandboxProvider,
  type LocalSandboxProvider,
} from "../../fixtures/local-sandbox-provider";
import { useDatabase } from "../../fixtures/sql";
import { withQueue } from "../../fixtures/config";

useDatabase();

let provider: LocalSandboxProvider;
let createSession: MockInstance<LocalSandboxProvider["createSession"]>;
const testApp = useAppContext(() => {
  provider = createLocalSandboxProvider();
  onTestFinished(() => provider.close());
  createSession = vi.spyOn(provider, "createSession");
  return { sandboxProvider: () => provider };
});

function options(
  overrides: Partial<AgentSandboxOptions> = {},
): AgentSandboxOptions {
  return {
    actorCommandEnv: async () => ({}),
    skills: [],
    traceContext: {},
    prepareSandbox: vi.fn(),
    onSandboxRefChanged: vi.fn(),
    ...overrides,
  };
}

async function bash(
  sandbox: ReturnType<typeof createAgentSandbox>,
  command: string,
) {
  return (await sandbox.tools.execute({
    toolName: "bash",
    input: { command },
  })) as { details: Record<string, unknown> };
}

describe("createAgentSandbox", () => {
  it("reads repository instructions from the sandbox", async () => {
    const sandbox = createAgentSandbox(testApp(), options());
    await bash(sandbox, "mkdir -p repos/junior/.git");
    await sandbox.workspace.writeFiles([
      { path: "repos/junior/AGENTS.md", content: "Use pnpm.\n" },
    ]);

    const instructions = await sandbox.captureRepositoryInstructions();

    expect(JSON.stringify(instructions)).toContain("Use pnpm.");
  });

  it("returns the preparing message to plugin bash callers", async () => {
    const queue = createInProcessQueue();
    const workspace: Workspace = {
      id: "workspace-1",
      name: "sentry-docs",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const handleAuthSignal = vi.fn(async () => {});
    const agentSandbox = createAgentSandbox(
      withQueue(testApp(), queue),
      options({ workspace }),
    );
    const pluginSandbox = createPluginToolSandbox(agentSandbox, {
      handleAuthSignal,
    });

    const result = await pluginSandbox.run({ cmd: "pwd" });

    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("sentry-docs");
    expect(handleAuthSignal).toHaveBeenCalledWith(
      expect.objectContaining({ status: "building" }),
    );
    expect(queue.pending()).toHaveLength(1);
    expect(createSession).not.toHaveBeenCalled();
  });

  it("runs plugin commands with quoted arguments and lets auth handling fail only failed commands", async () => {
    const handled: unknown[] = [];
    const agentSandbox = createAgentSandbox(testApp(), options());
    const pluginSandbox = createPluginToolSandbox(agentSandbox, {
      handleAuthSignal: async (details) => {
        handled.push(details);
      },
    });

    await expect(
      pluginSandbox.run({ cmd: "printf", args: ["%s|", "a b", "it's"] }),
    ).resolves.toEqual({ exitCode: 0, stdout: "a b|it's|", stderr: "" });
    expect(handled).toEqual([]);

    const failing = createPluginToolSandbox(agentSandbox, {
      handleAuthSignal: async () => {
        throw new Error("authorization paused");
      },
    });
    await expect(failing.run({ cmd: "true" })).resolves.toMatchObject({
      exitCode: 0,
    });
    await expect(failing.run({ cmd: "false" })).rejects.toThrow(
      "authorization paused",
    );
  });

  it("updates the run reference before awaiting durable persistence", async () => {
    const callOrder: string[] = [];
    const sandbox = createAgentSandbox(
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

    await bash(sandbox, "true");

    expect(callOrder.length).toBeGreaterThan(0);
    expect(callOrder.join(",")).toMatch(/^run,durable(,run,durable)*$/);
    const session = await createSession.mock.results[0]!.value;
    expect(sandbox.sandboxRef()?.id).toBe(session.sandboxId);
  });

  it("gives the sandbox the reference files of the app home", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "junior-home-"));
    onTestFinished(() => fs.rm(home, { recursive: true, force: true }));
    await fs.writeFile(path.join(home, "SOUL.md"), "soul");
    await fs.writeFile(path.join(home, "reference.md"), "reference");
    const sandbox = createAgentSandbox(
      createTestAppContext({
        paths: { home },
        sandboxProvider: () => provider,
      }),
      options(),
    );

    await bash(sandbox, "true");

    const file = (name: string) =>
      provider.readFile(path.posix.join(SANDBOX_DATA_ROOT, name));
    expect((await file("reference.md"))?.toString()).toBe("reference");
    expect(await file("SOUL.md")).toBeUndefined();
  });

  it("handles jr-rpc commands without touching the provider sandbox", async () => {
    const sandbox = createAgentSandbox(testApp(), options());

    const result = await bash(sandbox, "jr-rpc config get github.repo");

    expect(result.details).toMatchObject({
      command: "jr-rpc config get github.repo",
    });
    expect(createSession).not.toHaveBeenCalled();
  });

  it("runs ordinary tools and writes generated files into the sandbox", async () => {
    const sandbox = createAgentSandbox(testApp(), options());

    const result = await bash(sandbox, "printf hello");
    const [file] = await sandbox.writeGeneratedFiles([
      { data: Buffer.from("chart"), filename: "chart.txt" },
    ]);

    expect(result.details).toMatchObject({ exit_code: 0, stdout: "hello" });
    expect((await provider.readFile(file!.path))?.toString()).toBe("chart");
  });

  it("restores files after preparation and adds the save note to results", async () => {
    const calls: string[] = [];
    const notedWorkspaces: SandboxWorkspace[] = [];
    const files = {
      restore: async () => {
        calls.push("restore");
      },
      afterToolCall: async (_toolName: string, workspace: SandboxWorkspace) => {
        notedWorkspaces.push(workspace);
        return "not saved";
      },
    };
    const sandbox = createAgentSandbox(
      testApp(),
      options({
        files,
        prepareSandbox: async () => {
          calls.push("prepare");
        },
      }),
    );

    const result = await bash(sandbox, "true");

    expect(calls).toEqual(["prepare", "restore"]);
    expect(notedWorkspaces).toEqual([sandbox.workspace]);
    expect(result.details).toMatchObject({
      files_note: "not saved",
      exit_code: 0,
    });
  });
});
