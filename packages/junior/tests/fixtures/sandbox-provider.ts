import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import type {
  CreateSandboxSessionInput,
  SandboxSession,
} from "@/chat/sandbox/workspace";
import { localWorkspace } from "./local-workspace";

class LocalSandboxStoppedError extends Error {}
class LocalSandboxMissingError extends Error {}

/** One session of a local Sandbox, with what the sandbox code did to it. */
export interface LocalSandboxSession extends SandboxSession {
  /** The directory that holds the Sandbox files. */
  readonly root: string;
}

/** A sandbox provider whose Sandboxes are local directories. */
export interface LocalSandboxProvider extends SandboxProvider {
  /** Sessions that the provider started, in order. */
  sessions(): LocalSandboxSession[];
  /** What each `createSession` call asked for, in order. */
  creates(): CreateSandboxSessionInput[];
}

/**
 * Build a sandbox provider whose Sandboxes are temp directories, so sandbox
 * commands really run. A snapshot copies the directory. A local Sandbox cannot
 * install system packages, so its snapshots install nothing. Give it to the
 * test app as `sandboxProvider: () => provider`.
 */
export function localSandboxProvider(): LocalSandboxProvider {
  const root = mkdtempSync(path.join(os.tmpdir(), "junior-sandboxes-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const sessions: LocalSandboxSession[] = [];
  const creates: CreateSandboxSessionInput[] = [];
  let nextId = 0;

  const sandboxDir = (name: string) => path.join(root, "sandboxes", name);
  const snapshotDir = (id: string) => path.join(root, "snapshots", id);

  const startSession = (name: string): LocalSandboxSession => {
    const dir = sandboxDir(name);
    const workspace = localWorkspace(dir);
    let stopped = false;
    const live = <T extends unknown[], R>(
      operation: (...args: T) => Promise<R>,
    ) => {
      return async (...args: T): Promise<R> => {
        if (stopped) {
          throw new LocalSandboxStoppedError(`Sandbox ${name} is stopped`);
        }
        return await operation(...args);
      };
    };
    const resolve = (filePath: string) => path.join(dir, filePath);
    const session: LocalSandboxSession = {
      root: dir,
      sandboxId: name,
      sessionId: `${name}_session_${(nextId += 1)}`,
      keepsFilesAcrossSessions: true,
      startedAtMs: Date.now(),
      fs: {
        readFile: live(
          async (filePath, options) =>
            await fs.readFile(resolve(filePath), options.encoding),
        ),
        writeFile: live(async (filePath, content) => {
          await fs.mkdir(path.dirname(resolve(filePath)), { recursive: true });
          await fs.writeFile(resolve(filePath), content);
        }),
        readdir: live(async (filePath) => await fs.readdir(resolve(filePath))),
        stat: live(async (filePath) => await fs.stat(resolve(filePath))),
      },
      readFileToBuffer: live(async (input) => {
        try {
          return await workspace.readFileToBuffer(input);
        } catch (error) {
          if ((error as { code?: unknown }).code === "ENOENT") return null;
          throw error;
        }
      }),
      runCommand: live(workspace.runCommand),
      writeFiles: live(workspace.writeFiles),
      mkDir: live(async (dirPath) => {
        await fs.mkdir(resolve(dirPath), { recursive: true });
      }),
      extendTimeout: live(async () => {}),
      update: live(async () => {}),
      snapshot: live(async () => {
        const snapshotId = `snap_${(nextId += 1)}`;
        await fs.cp(dir, snapshotDir(snapshotId), { recursive: true });
        stopped = true;
        return { snapshotId };
      }),
      stop: async () => {
        stopped = true;
      },
    };
    sessions.push(session);
    return session;
  };

  return {
    sessions: () => [...sessions],
    creates: () => [...creates],
    errors: {
      isUnavailable: (error) => error instanceof LocalSandboxStoppedError,
      isMissing: (error) => error instanceof LocalSandboxMissingError,
      isSnapshotMissing: () => false,
      isSnapshotting: () => false,
      isTransient: () => false,
      isCommandStreamInterrupted: () => false,
    },
    async createSession(input) {
      creates.push(input);
      const name = input.name ?? `local_${(nextId += 1)}`;
      const dir = sandboxDir(name);
      if (input.snapshotId) {
        await fs.cp(snapshotDir(input.snapshotId), dir, { recursive: true });
      } else {
        await fs.mkdir(dir, { recursive: true });
      }
      return startSession(name);
    },
    async getSession(input) {
      const exists = await fs
        .stat(sandboxDir(input.name))
        .then(() => true)
        .catch(() => false);
      if (!exists) {
        throw new LocalSandboxMissingError(`Sandbox ${input.name} not found`);
      }
      return startSession(input.name);
    },
    async createWorkspaceSnapshotBuilder() {
      throw new Error("Local sandboxes do not build Workspace snapshots");
    },
    async getWorkspaceSnapshotBuilder() {
      throw new Error("Local sandboxes do not build Workspace snapshots");
    },
    async deleteWorkspaceSnapshotBuilders() {},
    selectSnapshotRuntime: () => ({ dependencies: [], postinstall: [] }),
  };
}
