import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSandboxWorkState } from "@/chat/sandbox/work-state";
import type { SandboxCommandInput } from "@/chat/sandbox/workspace";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd,
    env: {
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      ...process.env,
    },
    stdio: "ignore",
  });
}

function localSession(root: string) {
  return {
    async runCommand(input: SandboxCommandInput) {
      const args = [...(input.args ?? [])];
      args[args.length - 1] = root;
      const result = spawnSync(input.cmd, args, {
        encoding: "utf8",
        env: { ...process.env, ...input.env },
      });
      return {
        exitCode: result.status ?? 1,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
  };
}

function cloneWithCommit(root: string, origin: string, name: string): string {
  const dir = join(root, "repos", name);
  git(root, "clone", "-q", origin, dir);
  return dir;
}

describe("readSandboxWorkState", () => {
  it("separates clean, uncommitted and unpushed repositories", async () => {
    const root = mkdtempSync(join(tmpdir(), "work-state-"));
    const origin = join(root, "origin");
    mkdirSync(origin);
    git(origin, "init", "-q", "-b", "main");
    git(origin, "commit", "-q", "--allow-empty", "-m", "first");

    expect(await readSandboxWorkState(localSession(root))).toEqual({
      state: "none",
      repos: 0,
      dirtyRepos: 0,
      unpushedRepos: 0,
    });

    cloneWithCommit(root, origin, "clean");
    expect((await readSandboxWorkState(localSession(root))).state).toBe(
      "clean",
    );

    const edited = cloneWithCommit(root, origin, "edited");
    writeFileSync(join(edited, "notes.txt"), "draft");
    const committed = cloneWithCommit(root, origin, "committed");
    git(committed, "commit", "-q", "--allow-empty", "-m", "local only");

    expect(await readSandboxWorkState(localSession(root))).toEqual({
      state: "dirty",
      repos: 3,
      dirtyRepos: 1,
      unpushedRepos: 1,
    });
  });

  it("reports an unknown state when the check fails", async () => {
    const failing = {
      runCommand: async () => ({ exitCode: 1, stdout: "", stderr: "boom" }),
    };

    expect((await readSandboxWorkState(failing)).state).toBe("unknown");
  });
});
