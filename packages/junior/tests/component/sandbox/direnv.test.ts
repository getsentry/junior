import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { allowWorkspaceEnvrc } from "@/chat/sandbox/direnv";
import { createToolExecutors } from "@/chat/sandbox/tool-executors";
import { createLocalSandboxProvider } from "../../fixtures/local-sandbox-provider";

const FAKE_DIRENV = `#!/bin/bash
case "$1" in
  allow) dirname "$(realpath "$2")" >>"$HOME/allowed" ;;
  export)
    if [ ! -f .envrc ]; then
      echo "unset REPO_ENV"
    elif grep -qxF "$(pwd -P)" "$HOME/allowed"; then
      cat .envrc
    else
      echo "direnv: error .envrc is blocked" >&2
      exit 1
    fi
    ;;
esac
`;

async function startSandbox() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "junior-direnv-"));
  await fs.writeFile(path.join(home, "direnv"), FAKE_DIRENV, { mode: 0o755 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", `${home}:${process.env["PATH"]}`);
  const provider = createLocalSandboxProvider();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await provider.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  const session = await provider.createSession({ timeoutMs: 60_000 });
  await session.writeFiles([
    { path: "repos/one/.envrc", content: "export REPO_ENV=one\n" },
    { path: "repos/other/.envrc", content: "export REPO_ENV=other\n" },
  ]);
  await allowWorkspaceEnvrc(session, {
    repos: [
      { provider: "github", repo: "acme/one" },
      { provider: "github", repo: "acme/no-envrc" },
    ],
  });
  return createToolExecutors(session, {
    commandEnv: async () => ({}),
    throwIfSessionStopped: async () => {},
  });
}

describe("repository .envrc", () => {
  it("loads for a Workspace repository on cd and unloads outside it", async () => {
    const sandbox = await startSandbox();

    const result = await sandbox.bash({
      command:
        'set -eu; cd repos/one; echo "$REPO_ENV"; cd ../..; echo "${REPO_ENV-none}"',
    });

    expect(result).toMatchObject({ exitCode: 0, stdout: "one\nnone\n" });
  });

  it("loads when the command starts in the repository", async () => {
    const sandbox = await startSandbox();

    const result = await sandbox.bash({
      command: 'echo "$REPO_ENV"',
      cwd: "/vercel/sandbox/repos/one",
    });

    expect(result).toMatchObject({ exitCode: 0, stdout: "one\n" });
  });

  it("runs the command without an .envrc that is not approved", async () => {
    const sandbox = await startSandbox();

    const result = await sandbox.bash({
      command: 'set -eu; cd repos/other; echo "${REPO_ENV-none}"',
    });

    expect(result).toMatchObject({ exitCode: 0, stdout: "none\n" });
    expect(result.stderr).toContain(".envrc is blocked");
  });

  it("keeps the exit code of a failed cd", async () => {
    const sandbox = await startSandbox();

    const result = await sandbox.bash({
      command: "cd repos/missing || exit 7",
    });

    expect(result.exitCode).toBe(7);
  });
});
