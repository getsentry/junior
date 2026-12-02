import { FileSystem, Sandbox } from "@vercel/sandbox";
import { getVercelSandboxCredentials } from "@/chat/sandbox/vercel/credentials";
import { toVercelNetworkPolicy } from "@/chat/sandbox/egress/vercel";
import { vercelSandboxErrors } from "@/chat/sandbox/vercel/errors";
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
import { mapBounded } from "@/chat/fan-out";
import type { AppContext } from "@/app/context-types";

/**
 * Sandbox client options. Since 4.0, a client without `fetch` uses the SDK's
 * own undici `fetch` and skips process-level `fetch` replacements, such as the
 * eval proxy. So every request reads `globalThis.fetch` when it starts, and
 * the scope signal, when there is one, can abort it.
 */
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

/** Pin Junior's sandbox contract to one Vercel session without SDK replay. */
function adaptSession(
  app: Pick<AppContext, "config">,
  sandbox: Sandbox,
  options?: SandboxSessionOptions,
): SandboxSession {
  // Pin operations to the acquired VM session. The Sandbox convenience methods
  // may resume and replay an operation after a lifecycle failure.
  const session = sandbox.currentSession();
  const fileSystem = new FileSystem(session);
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

  return {
    sandboxId: sandbox.name,
    sessionId: session.sessionId,
    keepsFilesAcrossSessions: sandbox.persistent,
    startedAtMs: (session.startedAt ?? session.createdAt).getTime(),
    fs,
    createPreview(port) {
      return run(async () => {
        // `ports` replaces the whole list, so keep the routes that exist.
        const ports = new Set(session.routes.map((route) => route.port));
        if (!ports.has(port)) {
          await sandbox.update({ ports: [...ports, port] });
        }
        return session.domain(port);
      });
    },
    previewUrls() {
      return session.routes.map((route) => session.domain(route.port));
    },
    extendTimeout(duration) {
      return run(async () => await session.extendTimeout(duration));
    },
    mkDir(path) {
      return run(async () => await session.mkDir(path));
    },
    readFileToBuffer(input) {
      return run(async () => await session.readFileToBuffer(input));
    },
    async runCommand(input) {
      const result = await run(async () => await session.runCommand(input));
      const [stdout, stderr] = await Promise.all([
        run(async () => await result.stdout()),
        run(async () => await result.stderr()),
      ]);
      return {
        exitCode: result.exitCode,
        stdout,
        stderr,
      };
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
    update(params) {
      return run(
        async () =>
          await session.update(
            params.networkPolicy
              ? {
                  networkPolicy: toVercelNetworkPolicy(
                    app,
                    params.networkPolicy,
                  ),
                }
              : {},
          ),
      );
    },
    writeFiles(files) {
      return run(async () => await session.writeFiles(files));
    },
  };
}

/**
 * Each new VM session runs `update-ca-trust` from the guest init process, and
 * the session accepts commands before it finishes. While it rebuilds
 * `/etc/pki/ca-trust/extracted`, `/etc/ssl/certs/ca-certificates.crt` is
 * briefly missing, and an HTTPS client that starts then fails, such as curl
 * with exit 77. The `[u]` keeps the pattern from matching this command.
 */
const WAIT_FOR_BOOT_CA_REFRESH =
  "while grep -qsa '[u]pdate-ca-trust' /proc/[0-9]*/cmdline; do sleep 0.05; done";

/** Wait until the guest's boot CA refresh is done, so HTTPS works. */
async function waitForBootCaRefresh(
  session: SandboxSession,
  signal?: AbortSignal,
): Promise<void> {
  await session.runCommand({
    cmd: "sh",
    args: ["-c", WAIT_FOR_BOOT_CA_REFRESH],
    signal,
  });
}

/** Create a Sandbox and return a session pinned to its first VM session. */
async function createSandboxSession(
  app: Pick<AppContext, "config">,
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
  const sandbox = await Sandbox.create(
    input.snapshotId
      ? {
          ...shared,
          source: { type: "snapshot", snapshotId: input.snapshotId },
        }
      : {
          ...shared,
          ...(input.runtime ? { runtime: input.runtime } : undefined),
        },
  );
  const session = adaptSession(app, sandbox, input);
  await waitForBootCaRefresh(session, input.signal);
  return session;
}

/** Resume a named Sandbox and return a session pinned to its VM session. */
async function getSandboxSession(
  app: Pick<AppContext, "config">,
  input: { name: string } & SandboxSessionOptions,
): Promise<SandboxSession> {
  const sandbox = await Sandbox.get({
    name: input.name,
    resume: true,
    ...clientOptions(app, input.scopeSignal),
  });
  const session = adaptSession(app, sandbox, input);
  await waitForBootCaRefresh(session);
  return session;
}

/** Create the named, persistent Sandbox that owns one Workspace snapshot build. */
async function createWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "config">,
  input: CreateWorkspaceSnapshotBuilderInput,
): Promise<void> {
  await Sandbox.create({
    name: input.name,
    persistent: true,
    timeout: input.timeoutMs,
    runtime: input.runtime,
    signal: input.signal,
    ...clientOptions(app),
    ...(input.resources ? { resources: input.resources } : undefined),
  });
}

/** Resume the named Sandbox that owns one Workspace snapshot build. */
async function getWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "config">,
  name: string,
  signal?: AbortSignal,
): Promise<WorkspaceSnapshotBuilder> {
  const sandbox = await Sandbox.get({
    name,
    resume: true,
    signal,
    ...clientOptions(app),
  });
  return {
    session: () => adaptSession(app, sandbox),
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

/** Permanently delete named Workspace snapshot builders without resuming them. */
async function deleteWorkspaceSnapshotBuilders(
  app: Pick<AppContext, "config">,
  names: Iterable<string>,
): Promise<void> {
  let hasError = false;
  let firstError: unknown;
  await mapBounded([...new Set(names)], async (name) => {
    try {
      const sandbox = await Sandbox.get({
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

/** Create the Vercel Sandbox implementation of the sandbox provider. */
export function createVercelSandboxProvider(
  app: Pick<AppContext, "config">,
): SandboxProvider {
  return {
    errors: vercelSandboxErrors,
    createSession: (input) => createSandboxSession(app, input),
    getSession: (input) => getSandboxSession(app, input),
    createWorkspaceSnapshotBuilder: (input) =>
      createWorkspaceSnapshotBuilder(app, input),
    getWorkspaceSnapshotBuilder: (name, signal) =>
      getWorkspaceSnapshotBuilder(app, name, signal),
    deleteWorkspaceSnapshotBuilders: (names) =>
      deleteWorkspaceSnapshotBuilders(app, names),
  };
}
