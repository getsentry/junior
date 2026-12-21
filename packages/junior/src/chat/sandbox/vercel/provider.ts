import { FileSystem, Sandbox } from "@vercel/sandbox";
import { runSessionCommand } from "@/chat/sandbox/vercel/command";
import { getVercelSandboxCredentials } from "@/chat/sandbox/vercel/credentials";
import { toVercelNetworkPolicy } from "@/chat/sandbox/egress/vercel";
import { vercelSandboxErrors } from "@/chat/sandbox/vercel/errors";
import { writeVercelFileStream } from "@/chat/sandbox/vercel/stream-write";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import type {
  CreateWorkspaceSnapshotBuilderInput,
  WorkspaceSnapshotBuilder,
} from "@/chat/sandbox/snapshot/workspace";
import type {
  CreateSandboxSessionInput,
  SandboxFileSystem,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";
import {
  SANDBOX_AGENT_CGROUP,
  SANDBOX_CGROUP_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import { mapBounded } from "@/fan-out";
import type { AppContext } from "@/app/context-types";

// TODO: Revisit these 4 days, chosen so Friday's work outlasts a weekend, after a week of sandbox.work_state spans.
const PERSISTED_SNAPSHOT_EXPIRATION_MS = 4 * 24 * 60 * 60 * 1000;

function clientOptions(app: Pick<AppContext, "config">, signal?: AbortSignal) {
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (!signal) return globalThis.fetch(input, init);
    const requestSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return globalThis.fetch(input, {
      ...init,
      signal: requestSignal ? AbortSignal.any([requestSignal, signal]) : signal,
    });
  };
  return { ...getVercelSandboxCredentials(app), fetch };
}

export interface VercelSandboxSdk {
  create(params: Parameters<typeof Sandbox.create>[0]): Promise<Sandbox>;
  get(params: Parameters<typeof Sandbox.get>[0]): Promise<Sandbox>;
  fileSystem(session: VercelSandboxVmSession): SandboxFileSystem;
}

type VercelSandboxVmSession = ReturnType<Sandbox["currentSession"]>;

export const vercelSandboxSdk: VercelSandboxSdk = {
  create: (params) => Sandbox.create(params),
  get: (params) => Sandbox.get(params),
  fileSystem: (session) => new FileSystem(session),
};

function adaptSession(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  sandbox: Sandbox,
  options?: SandboxSessionOptions,
): SandboxSession {
  const session = sandbox.currentSession();
  const fileSystem = sdk.fileSystem(session);
  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (vercelSandboxErrors.isUnavailable(error)) {
        options?.onUnavailable?.(session.sessionId);
      }
      throw error;
    }
  };
  const fs: SandboxFileSystem = {
    readFile: async (filePath, readOptions) =>
      await run(async () => await fileSystem.readFile(filePath, readOptions)),
    writeFile: async (filePath, content, writeOptions) =>
      await run(
        async () => await fileSystem.writeFile(filePath, content, writeOptions),
      ),
    readdir: async (filePath, readOptions) =>
      await run(async () => await fileSystem.readdir(filePath, readOptions)),
    stat: async (filePath, statOptions) =>
      await run(async () => await fileSystem.stat(filePath, statOptions)),
  };

  const previewPorts = () =>
    session.routes
      .map((route) => route.port)
      .filter((port) => port !== session.interactivePort);

  return {
    sandboxId: sandbox.name,
    sessionId: session.sessionId,
    get keepsFilesAcrossSessions() {
      return sandbox.persistent;
    },
    startedAtMs: (session.startedAt ?? session.createdAt).getTime(),
    fs,
    createPreview(port) {
      return run(async () => {
        const ports = new Set(previewPorts());
        if (!ports.has(port)) {
          await sandbox.update({ ports: [...ports, port] });
        }
        return session.domain(port);
      });
    },
    previewUrls() {
      return previewPorts().map((port) => session.domain(port));
    },
    keepRunningUntil(untilMs) {
      return run(async () => {
        const deadline = stopDeadline(session);
        if (deadline < untilMs) {
          await session.extendTimeout(untilMs - deadline);
        }
      });
    },
    mkDir(path) {
      return run(async () => await session.mkDir(path));
    },
    readFileToBuffer(input, callOptions) {
      return run(
        async () => await session.readFileToBuffer(input, callOptions),
      );
    },
    async runCommand(input) {
      return await runSessionCommand(input, async (command) => {
        const result = await run(async () => await session.runCommand(command));
        const [stdout, stderr] = await Promise.all([
          run(async () => await result.stdout()),
          run(async () => await result.stderr()),
        ]);
        return {
          exitCode: result.exitCode,
          stdout,
          stderr,
        };
      });
    },
    snapshot(snapshotOptions) {
      return run(async () => {
        const snapshot = await session.snapshot(snapshotOptions);
        return { snapshotId: snapshot.snapshotId };
      });
    },
    stop() {
      return run(async () => await session.stop());
    },
    update(params, callOptions) {
      return run(async () => {
        if (params.networkPolicy) {
          await session.update(
            {
              networkPolicy: toVercelNetworkPolicy(app, params.networkPolicy),
            },
            callOptions,
          );
        }
        if (params.persistent !== undefined) {
          await sandbox.update(
            params.persistent
              ? {
                  persistent: true,
                  snapshotExpiration: PERSISTED_SNAPSHOT_EXPIRATION_MS,
                  keepLastSnapshots: { count: 1, deleteEvicted: true },
                }
              : { persistent: false },
            callOptions,
          );
        }
      });
    },
    writeFiles(files, callOptions) {
      return run(async () => await session.writeFiles(files, callOptions));
    },
    writeFileStream(file, callOptions) {
      return run(
        async () =>
          await writeVercelFileStream(session, file, callOptions?.signal),
      );
    },
  };
}

const CONTAIN_AGENT_COMMANDS = [
  "set -eu",
  `[ -d ${SANDBOX_AGENT_CGROUP} ] && exit 0`,
  `mkdir -p ${SANDBOX_CGROUP_ROOT}/junior`,
  "tries=0",
  `until printf '+cpu +memory\\n' 2>/dev/null >${SANDBOX_CGROUP_ROOT}/cgroup.subtree_control; do`,
  "  tries=$((tries + 1))",
  '  [ "$tries" -le 5 ]',
  `  pids=$(cat ${SANDBOX_CGROUP_ROOT}/cgroup.procs)`,
  "  for pid in $pids; do",
  `    printf '%s\\n' "$pid" 2>/dev/null >${SANDBOX_CGROUP_ROOT}/junior/cgroup.procs || :`,
  "  done",
  "done",
  "kb=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)",
  `mkdir ${SANDBOX_AGENT_CGROUP}`,
  `printf '%s\\n' $((kb * 768)) >${SANDBOX_AGENT_CGROUP}/memory.high`,
  `printf '%s\\n' $((kb * 1024 * 17 / 20)) >${SANDBOX_AGENT_CGROUP}/memory.max`,
  `printf '10\\n' >${SANDBOX_AGENT_CGROUP}/cpu.weight`,
].join("\n");

const PREPARE_GUEST = [
  "while grep -qsa '[u]pdate-ca-' /proc/[0-9]*/cmdline; do sleep 0.05; done",
  `mkdir -p ${SANDBOX_WORKSPACE_ROOT}`,
  'sudo -n sh -c "$0" || :',
].join("\n");

async function prepareGuest(
  session: SandboxSession,
  signal?: AbortSignal,
): Promise<void> {
  const result = await session.runCommand({
    cmd: "sh",
    args: ["-c", PREPARE_GUEST, CONTAIN_AGENT_COMMANDS],
    signal,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Sandbox guest preparation failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
    );
  }
}

async function createSandboxSession(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  input: CreateSandboxSessionInput,
): Promise<SandboxSession> {
  const shared = {
    timeout: input.timeoutMs,
    ...(input.name ? { name: input.name } : undefined),
    ...(input.persistent !== undefined
      ? { persistent: input.persistent }
      : undefined),
    ...(input.networkPolicy
      ? { networkPolicy: toVercelNetworkPolicy(app, input.networkPolicy) }
      : undefined),
    ...(input.resources ? { resources: input.resources } : undefined),
    ...(input.signal ? { signal: input.signal } : undefined),
    ...clientOptions(app, input.scopeSignal),
  };
  const sandbox = await sdk.create(
    input.snapshotId
      ? {
          ...shared,
          source: { type: "snapshot", snapshotId: input.snapshotId },
        }
      : {
          ...shared,
          ...(input.runtime ? { image: input.runtime } : undefined),
        },
  );
  const session = adaptSession(app, sdk, sandbox, input);
  await prepareGuest(session, input.signal);
  return session;
}

async function getSandboxSession(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  input: { name: string } & SandboxSessionOptions,
): Promise<SandboxSession> {
  const sandbox = await sdk.get({
    name: input.name,
    resume: true,
    ...clientOptions(app, input.scopeSignal),
  });
  const session = adaptSession(app, sdk, sandbox, input);
  await prepareGuest(session);
  return session;
}

function stopDeadline(session: ReturnType<Sandbox["currentSession"]>): number {
  return (session.startedAt ?? session.createdAt).getTime() + session.timeout;
}

async function keepSandboxRunningUntil(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  input: { name: string; untilMs: number },
): Promise<boolean> {
  let sandbox: Sandbox;
  try {
    sandbox = await sdk.get({
      name: input.name,
      resume: false,
      ...clientOptions(app),
    });
  } catch (error) {
    if (vercelSandboxErrors.isMissing(error)) return false;
    throw error;
  }
  const session = sandbox.currentSession();
  if (session.status !== "running") return false;
  const deadline = stopDeadline(session);
  if (deadline >= input.untilMs) return true;
  try {
    await session.extendTimeout(input.untilMs - deadline);
  } catch (error) {
    if (vercelSandboxErrors.isUnavailable(error)) return false;
    throw error;
  }
  return true;
}

async function createWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  input: CreateWorkspaceSnapshotBuilderInput,
): Promise<void> {
  const sandbox = await sdk.create({
    name: input.name,
    persistent: true,
    timeout: input.timeoutMs,
    image: input.runtime,
    signal: input.signal,
    ...clientOptions(app),
    ...(input.resources ? { resources: input.resources } : undefined),
  });
  await prepareGuest(adaptSession(app, sdk, sandbox), input.signal);
}

async function getWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  name: string,
  signal?: AbortSignal,
): Promise<WorkspaceSnapshotBuilder> {
  const sandbox = await sdk.get({
    name,
    resume: true,
    signal,
    ...clientOptions(app),
  });
  return {
    session: () => adaptSession(app, sdk, sandbox),
    async startDetachedCommand(input) {
      const command = await sandbox.runCommand({ ...input, detached: true });
      return command.cmdId;
    },
    getCommand: (commandId, options) => sandbox.getCommand(commandId, options),
    async snapshot(options) {
      const snapshot = await sandbox.snapshot(options);
      return {
        snapshotId: snapshot.snapshotId,
        ...(typeof snapshot.sizeBytes === "number"
          ? { sizeBytes: snapshot.sizeBytes }
          : undefined),
      };
    },
  };
}

async function deleteWorkspaceSnapshotBuilders(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
  names: Iterable<string>,
): Promise<void> {
  let hasError = false;
  let firstError: unknown;
  await mapBounded([...new Set(names)], async (name) => {
    try {
      const sandbox = await sdk.get({
        name,
        resume: false,
        ...clientOptions(app),
      });
      await sandbox.delete();
    } catch (error) {
      if (!vercelSandboxErrors.isMissing(error)) {
        if (!hasError) firstError = error;
        hasError = true;
      }
    }
  });
  if (hasError) throw firstError;
}

export function createVercelSandboxProvider(
  app: Pick<AppContext, "config">,
  sdk: VercelSandboxSdk,
): SandboxProvider {
  return {
    errors: vercelSandboxErrors,
    createSession: (input) => createSandboxSession(app, sdk, input),
    getSession: (input) => getSandboxSession(app, sdk, input),
    keepRunningUntil: (input) => keepSandboxRunningUntil(app, sdk, input),
    createWorkspaceSnapshotBuilder: (input) =>
      createWorkspaceSnapshotBuilder(app, sdk, input),
    getWorkspaceSnapshotBuilder: (name, signal) =>
      getWorkspaceSnapshotBuilder(app, sdk, name, signal),
    deleteWorkspaceSnapshotBuilders: (names) =>
      deleteWorkspaceSnapshotBuilders(app, sdk, names),
  };
}
