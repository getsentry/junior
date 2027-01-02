import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { extractFileStream } from "./extract-file-stream";
import { matchesSandboxEgressDomain } from "@/chat/egress/policy";
import type { SandboxEgressRequest } from "@/chat/egress/proxy";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";
import {
  SANDBOX_SCRATCH_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
  SandboxSession,
} from "@/chat/sandbox/workspace";
import type { SandboxNetworkPolicy } from "@/chat/egress/network-policy";

class MissingLocalSandboxError extends Error {}

const SANDBOX_PATH =
  /(?<![\w./-])(\/vercel\/sandbox|\/tmp\/jr)(?=\/|$|[^\w.-])/g;

export interface LocalSandboxProvider extends SandboxProvider {
  readFile(sandboxPath: string): Promise<Buffer | undefined>;
  removePath(sandboxPath: string): Promise<void>;
  created(): number;
  resumed(): number;
  failNextCreate(error: Error): void;
  failResumes(error: Error): void;
  stopped(): number;
  keptRunningUntil(name: string): number | undefined;
  close(): Promise<void>;
}

export type LocalSandboxEgress = (
  request: SandboxEgressRequest,
) => Promise<Response>;

type EgressProxy = { server: http.Server; url: string };

async function startEgressProxy(
  egress: LocalSandboxEgress,
  policies: Map<string, SandboxNetworkPolicy>,
  sessions: string[],
): Promise<EgressProxy> {
  const server = http.createServer((req, res) => {
    const user = Buffer.from(
      (req.headers["proxy-authorization"] ?? "").replace(/^Basic /, ""),
      "base64",
    )
      .toString()
      .split(":")[0];
    const egressId = sessions[Number(user)];
    const policy = egressId ? policies.get(egressId) : undefined;
    const target = new URL(req.url ?? "", "http://invalid");
    const credentialEgress =
      typeof policy === "object" ? policy.credentialEgress : undefined;
    if (
      !egressId ||
      !credentialEgress?.domains.some((domain) =>
        matchesSandboxEgressDomain(target.hostname, domain),
      )
    ) {
      res.writeHead(403).end("Not a credentialed domain");
      return;
    }
    const upstreamUrl = new URL(`https://${target.host}${target.pathname}`);
    upstreamUrl.search = target.search;
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string" && !/^(host|proxy-.*)$/.test(name)) {
        headers.set(name, value);
      }
    }
    void egress({
      request: new Request(upstreamUrl, { method: req.method, headers }),
      egressId,
      upstreamUrl,
      credentialToken: credentialEgress.credentialToken,
    }).then(
      async (response) => {
        res.writeHead(response.status).end(await response.text());
      },
      (error: unknown) => {
        res.writeHead(502).end(String(error));
      },
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { server, url: `127.0.0.1:${port}` };
}

export function createLocalSandboxProvider({
  egress,
}: { egress?: LocalSandboxEgress } = {}): LocalSandboxProvider {
  const directories: string[] = [];
  const policies = new Map<string, SandboxNetworkPolicy>();
  const egressSessions: string[] = [];
  let egressProxy: Promise<EgressProxy> | undefined;
  const named = new Map<string, string>();
  const roots = new Map<string, string>();
  const deadlines = new Map<string, number>();
  const snapshots = new Map<string, string>();
  const previewPorts = new Map<string, Set<number>>();
  let latestRoot: string | undefined;
  let sequence = 0;
  let created = 0;
  let resumed = 0;
  let nextCreateError: Error | undefined;
  let resumeError: Error | undefined;
  let stopped = 0;
  const sessions = new Map<string, { number: number; startedAtMs: number }>();
  const runningSession = (root: string) => {
    let running = sessions.get(root);
    if (!running) {
      running = { number: stopped + 1, startedAtMs: Date.now() };
      sessions.set(root, running);
    }
    return running;
  };

  const makeDirectory = async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-local-sandbox-"),
    );
    directories.push(directory);
    return directory;
  };
  const hostPath = (root: string, sandboxPath: string) =>
    path.join(root, path.posix.resolve(SANDBOX_WORKSPACE_ROOT, sandboxPath));
  const gitConfigPath = (root: string) => path.join(root, ".gitconfig");
  const mapArgument = (root: string, value: string) =>
    value.replace(SANDBOX_PATH, (match) => path.join(root, match));

  const proxyEnv = async (
    sessionId: string,
  ): Promise<Record<string, string>> => {
    const policy = policies.get(sessionId);
    if (!egress || typeof policy !== "object" || !policy.credentialEgress) {
      return {};
    }
    egressProxy ??= startEgressProxy(egress, policies, egressSessions);
    const { url } = await egressProxy;
    if (!egressSessions.includes(sessionId)) egressSessions.push(sessionId);
    const proxy = `http://${egressSessions.indexOf(sessionId)}:x@${url}`;
    return { http_proxy: proxy, HTTP_PROXY: proxy };
  };

  const runCommand = async (
    root: string,
    sessionId: string,
    input: SandboxCommandInput,
  ): Promise<SandboxCommandResult> => {
    const proxy = await proxyEnv(sessionId);
    const cwd = input.cwd ?? SANDBOX_WORKSPACE_ROOT;
    if (!existsSync(hostPath(root, cwd))) {
      throw new Error(
        `failed to start process: chdir ${cwd}: no such file or directory`,
      );
    }
    return await new Promise((resolve, reject) => {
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
          cwd: hostPath(root, cwd),
          env: {
            ...process.env,
            HOME: root,
            GIT_CONFIG_GLOBAL: gitConfigPath(root),
            ...env,
            ...proxy,
          },
          maxBuffer: 64 * 1024 * 1024,
          signal: input.signal,
          timeout: input.timeoutMs,
        },
        (error, stdout, stderr) => {
          if (input.signal?.aborted) {
            reject(input.signal.reason);
            return;
          }
          const code = (error as { code?: unknown } | null)?.code;
          const sandboxPaths = (output: string) => output.replaceAll(root, "");
          resolve({
            exitCode: error ? (typeof code === "number" ? code : 1) : 0,
            stderr: sandboxPaths(String(stderr)),
            stdout: sandboxPaths(String(stdout)),
          });
        },
      );
    });
  };

  const session = (root: string, sandboxId: string): SandboxSession => {
    latestRoot = root;
    roots.set(sandboxId, root);
    const running = runningSession(root);
    const sessionId = `${sandboxId}:session-${running.number}`;
    const ports = previewPorts.get(root) ?? new Set<number>();
    previewPorts.set(root, ports);
    const previewUrl = (port: number) =>
      `https://${sandboxId.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${port}.preview.localhost`;
    return {
      sandboxId,
      sessionId,
      keepsFilesAcrossSessions: true,
      startedAtMs: running.startedAtMs,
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
      keepRunningUntil: async () => {},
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
      runCommand: async (input) => await runCommand(root, sessionId, input),
      snapshot: async () => {
        const copy = await makeDirectory();
        await fs.cp(root, copy, { recursive: true });
        const snapshotId = `local-snapshot-${(sequence += 1)}`;
        snapshots.set(snapshotId, copy);
        return { snapshotId };
      },
      stop: async () => {
        if (sessions.get(root) !== running) return;
        sessions.delete(root);
        stopped += 1;
      },
      update: async ({ networkPolicy }) => {
        if (networkPolicy) policies.set(sessionId, networkPolicy);
      },
      writeFiles: async (files) => {
        for (const file of files) {
          const target = hostPath(root, file.path);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, file.content);
          if (file.mode !== undefined) await fs.chmod(target, file.mode);
        }
      },
      writeFileStream: async (file) =>
        await extractFileStream(hostPath(root, file.path), file),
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
      const error = nextCreateError;
      nextCreateError = undefined;
      if (error) throw error;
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
      const testGitConfig = process.env["GIT_CONFIG_GLOBAL"];
      await fs.writeFile(
        gitConfigPath(root),
        testGitConfig ? `[include]\n\tpath = ${testGitConfig}\n` : "",
      );
      const sandboxId = input.name ?? `local-sandbox-${(sequence += 1)}`;
      if (input.name) named.set(input.name, root);
      const started = session(root, sandboxId);
      if (input.networkPolicy) {
        policies.set(started.sessionId, input.networkPolicy);
      }
      return started;
    },
    async getSession(input) {
      if (resumeError) throw resumeError;
      const root = named.get(input.name);
      if (!root) {
        throw new MissingLocalSandboxError(`No Sandbox named ${input.name}`);
      }
      resumed += 1;
      return session(root, input.name);
    },
    createWorkspaceSnapshotBuilder: async () => {
      throw new Error("The local sandbox provider builds no Workspaces");
    },
    getWorkspaceSnapshotBuilder: async () => {
      throw new Error("The local sandbox provider builds no Workspaces");
    },
    deleteWorkspaceSnapshotBuilders: async () => {},
    async keepRunningUntil(input) {
      const root = roots.get(input.name);
      if (!root || !sessions.has(root)) return false;
      deadlines.set(
        input.name,
        Math.max(deadlines.get(input.name) ?? 0, input.untilMs),
      );
      return true;
    },
    selectSnapshotRuntime: () => ({ dependencies: [], postinstall: [] }),
    failNextCreate(error) {
      nextCreateError = error;
    },
    failResumes(error) {
      resumeError = error;
    },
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
    resumed: () => resumed,
    stopped: () => stopped,
    keptRunningUntil: (name) => deadlines.get(name),
    async close() {
      const proxy = await egressProxy;
      proxy?.server.close();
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
