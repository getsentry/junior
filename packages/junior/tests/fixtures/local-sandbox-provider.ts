// A sandbox provider for fixtures that run a whole app, so sandbox tools run
// on both engines with no Vercel Sandbox. Each Sandbox is a temp directory.
// Sandbox paths, such as `/vercel/sandbox/x`, map into it, in file calls and
// in command arguments, so commands run on the host but stay in the
// directory. A snapshot is a copy of the directory.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import {
  SANDBOX_SCRATCH_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
  SandboxSession,
} from "@/chat/sandbox/workspace";

/** The error for a named Sandbox that this provider never made. */
class MissingLocalSandboxError extends Error {}

// A sandbox root at the start of a path or an argument word.
const SANDBOX_PATH =
  /(?<![\w./-])(\/vercel\/sandbox|\/tmp\/jr)(?=\/|$|[^\w.-])/g;

/** The local sandbox provider, and the files of the Sandboxes it made. */
export interface LocalSandboxProvider extends SandboxProvider {
  /** A file of the latest Sandbox, or undefined when it has none there. */
  readFile(sandboxPath: string): Promise<Buffer | undefined>;
  /** Delete a path of the latest Sandbox, as a change outside Junior does. */
  removePath(sandboxPath: string): Promise<void>;
  /** How many Sandboxes the provider made. */
  created(): number;
  /** Delete every directory that the provider made. */
  close(): Promise<void>;
}

/** Create a provider whose Sandboxes are temp directories on this host. */
export function createLocalSandboxProvider(): LocalSandboxProvider {
  const directories: string[] = [];
  const named = new Map<string, string>();
  const snapshots = new Map<string, string>();
  // The ports that each Sandbox directory serves a Preview of.
  const previewPorts = new Map<string, Set<number>>();
  let latestRoot: string | undefined;
  let sequence = 0;
  let created = 0;

  const makeDirectory = async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-local-sandbox-"),
    );
    directories.push(directory);
    return directory;
  };
  const hostPath = (root: string, sandboxPath: string) =>
    path.join(root, path.posix.resolve(SANDBOX_WORKSPACE_ROOT, sandboxPath));
  const mapArgument = (root: string, value: string) =>
    value.replace(SANDBOX_PATH, (match) => path.join(root, match));

  const runCommand = (
    root: string,
    input: SandboxCommandInput,
  ): Promise<SandboxCommandResult> =>
    new Promise((resolve, reject) => {
      const env = Object.fromEntries(
        Object.entries(input.env ?? {}).map(([key, value]) => [
          key,
          mapArgument(root, value),
        ]),
      );
      execFile(
        input.cmd,
        (input.args ?? []).map((arg) => mapArgument(root, arg)),
        {
          cwd: hostPath(root, input.cwd ?? SANDBOX_WORKSPACE_ROOT),
          env: { ...process.env, ...env },
          maxBuffer: 64 * 1024 * 1024,
          signal: input.signal,
          timeout: input.timeoutMs,
        },
        (error, stdout, stderr) => {
          // A Sandbox rejects a command that its signal stops.
          if (input.signal?.aborted) {
            reject(input.signal.reason);
            return;
          }
          const code = (error as { code?: unknown } | null)?.code;
          // Output names sandbox paths, as in a real Sandbox.
          const sandboxPaths = (output: string) => output.replaceAll(root, "");
          resolve({
            exitCode: error ? (typeof code === "number" ? code : 1) : 0,
            stderr: sandboxPaths(String(stderr)),
            stdout: sandboxPaths(String(stdout)),
          });
        },
      );
    });

  const session = (root: string, sandboxId: string): SandboxSession => {
    latestRoot = root;
    const ports = previewPorts.get(root) ?? new Set<number>();
    previewPorts.set(root, ports);
    // A Preview URL names the Sandbox and the port, and serves nothing.
    const previewUrl = (port: number) =>
      `https://${sandboxId.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${port}.preview.localhost`;
    return {
      sandboxId,
      sessionId: `${sandboxId}:session`,
      keepsFilesAcrossSessions: true,
      startedAtMs: Date.now(),
      fs: {
        readFile: async (filePath, options) =>
          await fs.readFile(hostPath(root, filePath), options.encoding),
        writeFile: async (filePath, content, options) => {
          const target = hostPath(root, filePath);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, content, options?.encoding);
        },
        readdir: async (filePath) => await fs.readdir(hostPath(root, filePath)),
        stat: async (filePath) => await fs.stat(hostPath(root, filePath)),
      },
      createPreview: async (port) => {
        ports.add(port);
        return previewUrl(port);
      },
      previewUrls: () => [...ports].map(previewUrl),
      extendTimeout: async () => {},
      mkDir: async (dirPath) => {
        await fs.mkdir(hostPath(root, dirPath), { recursive: true });
      },
      readFileToBuffer: async (input) => {
        const target = hostPath(
          root,
          path.posix.resolve(input.cwd ?? SANDBOX_WORKSPACE_ROOT, input.path),
        );
        return await fs.readFile(target).catch(() => null);
      },
      runCommand: async (input) => await runCommand(root, input),
      snapshot: async () => {
        const copy = await makeDirectory();
        await fs.cp(root, copy, { recursive: true });
        const snapshotId = `local-snapshot-${(sequence += 1)}`;
        snapshots.set(snapshotId, copy);
        return { snapshotId };
      },
      stop: async () => {},
      update: async () => {},
      writeFiles: async (files) => {
        for (const file of files) {
          const target = hostPath(root, file.path);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, file.content);
          if (file.mode !== undefined) await fs.chmod(target, file.mode);
        }
      },
    };
  };

  return {
    errors: {
      isUnavailable: () => false,
      isMissing: (error) => error instanceof MissingLocalSandboxError,
      isSnapshotMissing: () => false,
      isSnapshotting: () => false,
      isTransient: () => false,
      isCommandStreamInterrupted: () => false,
    },
    async createSession(input) {
      created += 1;
      const root = await makeDirectory();
      const snapshot = input.snapshotId && snapshots.get(input.snapshotId);
      if (snapshot) {
        await fs.cp(snapshot, root, { recursive: true });
      } else {
        for (const sandboxPath of [
          SANDBOX_WORKSPACE_ROOT,
          SANDBOX_SCRATCH_ROOT,
        ]) {
          await fs.mkdir(hostPath(root, sandboxPath), { recursive: true });
        }
      }
      const sandboxId = input.name ?? `local-sandbox-${(sequence += 1)}`;
      if (input.name) named.set(input.name, root);
      return session(root, sandboxId);
    },
    async getSession(input) {
      const root = named.get(input.name);
      if (!root) {
        throw new MissingLocalSandboxError(`No Sandbox named ${input.name}`);
      }
      return session(root, input.name);
    },
    createWorkspaceSnapshotBuilder: async () => {
      throw new Error("The local sandbox provider builds no Workspaces");
    },
    getWorkspaceSnapshotBuilder: async () => {
      throw new Error("The local sandbox provider builds no Workspaces");
    },
    deleteWorkspaceSnapshotBuilders: async () => {},
    // Host tools stand in for runtime dependencies, so none is installed.
    selectSnapshotRuntime: () => ({ dependencies: [], postinstall: [] }),
    async readFile(sandboxPath) {
      if (!latestRoot) return undefined;
      return await fs
        .readFile(hostPath(latestRoot, sandboxPath))
        .catch(() => undefined);
    },
    async removePath(sandboxPath) {
      if (!latestRoot) throw new Error("No Sandbox to change");
      await fs.rm(hostPath(latestRoot, sandboxPath), {
        recursive: true,
        force: true,
      });
    },
    created: () => created,
    async close() {
      await Promise.all(
        directories
          .splice(0)
          .map((directory) =>
            fs.rm(directory, { recursive: true, force: true }),
          ),
      );
    },
  };
}
