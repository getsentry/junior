import { describe, expect, it, vi } from "vitest";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import {
  prepareWorkspaceRepositories,
  workspaceSetupCommand,
  workspaceSetupFailureDetail,
  workspaceSnapshotSetupCommand,
} from "@/chat/sandbox/prepare-workspace";

describe("Workspace snapshot setup command", () => {
  it("removes credential egress before repository finalization", async () => {
    const calls: string[] = [];
    const sandbox: SandboxSession = {
      sandboxId: "sandbox-one",
      sessionId: "session-one",
      keepsFilesAcrossSessions: false,
      startedAtMs: Date.now(),
      fs: {
        readFile: vi.fn(),
        readdir: vi.fn(),
        stat: vi.fn(),
        writeFile: vi.fn(),
      },
      keepRunningUntil: vi.fn(),
      mkDir: vi.fn(),
      readFileToBuffer: vi.fn(),
      runCommand: vi.fn(),
      snapshot: vi.fn(),
      stop: vi.fn(),
      update: vi.fn(async () => {
        calls.push("route removed");
      }),
      writeFiles: vi.fn(),
      writeFileStream: vi.fn(),
    };

    await prepareWorkspaceRepositories({
      sandbox,
      workspace: {
        id: "workspace-one",
        name: "one",
        setupScript: "",
        vcpus: null,
        repos: [],
        snapshot: null,
      },
      applyNetworkPolicy: async () => calls.push("route added"),
      prepareRepositories: async () => {
        calls.push("prepared");
        return () => {
          calls.push("finalized");
        };
      },
      removeCredentialRoute: true,
    });

    expect(calls).toEqual([
      "route added",
      "prepared",
      "route removed",
      "finalized",
    ]);
  });
  it("keeps a bounded tail of stdout and stderr on failure", () => {
    const detail = workspaceSetupFailureDetail({
      exitCode: 1,
      stdout: `old output\n${"x".repeat(8_000)}`,
      stderr: "ERR_WORKER_OUT_OF_MEMORY",
    });

    expect(detail).toHaveLength(7_000);
    expect(detail.startsWith("[earlier setup output truncated]\n")).toBe(true);
    expect(detail).not.toContain("old output");
    expect(detail.endsWith("stderr:\nERR_WORKER_OUT_OF_MEMORY")).toBe(true);
  });

  it("uses the exit code when the command has no output", () => {
    expect(
      workspaceSetupFailureDetail({ exitCode: 7, stdout: "", stderr: "" }),
    ).toBe("exit 7");
  });

  it("uses one stable lock and result for repeated launches", () => {
    const command = workspaceSnapshotSetupCommand(
      {
        id: "workspace-one",
        name: "one",
        setupScript: "printf ready",
        vcpus: null,
        repos: [],
        snapshot: null,
      },
      "build-one",
    );

    expect(command.args.at(-1)).toBe("printf ready");
    expect(command.env["NODE_OPTIONS"]).toBe("--max-old-space-size=4096");
    expect(command.args.join("\n")).toContain(
      "/tmp/junior-snapshot-build-build-one/lock",
    );
    expect(command.args.join("\n")).toContain(
      "/tmp/junior-snapshot-build-build-one/exit",
    );
  });

  it("gives regular Workspace setup commands more Node heap", () => {
    const command = workspaceSetupCommand({
      id: "workspace-one",
      name: "one",
      setupScript: "printf ready",
      vcpus: null,
      repos: [],
      snapshot: null,
    });

    expect(command.env["NODE_OPTIONS"]).toBe("--max-old-space-size=4096");
  });
});
