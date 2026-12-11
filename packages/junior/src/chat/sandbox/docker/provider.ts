import type { AppContext } from "@/app/context-types";
import { DockerApiError, dockerRequest } from "@/chat/sandbox/docker/api";
import {
  createContainer,
  getContainer,
  keepContainerRunningUntil,
  newSandboxName,
  removeContainer,
} from "@/chat/sandbox/docker/container";
import { applyEgressPolicy, egressCaPem } from "@/chat/sandbox/docker/egress";
import { dockerSandboxErrors } from "@/chat/sandbox/docker/errors";
import {
  startDetachedCommand,
  waitForDetachedCommand,
} from "@/chat/sandbox/docker/exec";
import { ensureRuntimeImage } from "@/chat/sandbox/docker/runtime-image";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  adaptSession,
  commitSnapshot,
  SNAPSHOT_REPOSITORY,
} from "@/chat/sandbox/docker/session";
import type { SandboxProvider, SnapshotRuntime } from "@/chat/sandbox/provider";
import type {
  CreateWorkspaceSnapshotBuilderInput,
  WorkspaceSnapshotBuilder,
} from "@/chat/sandbox/snapshot/workspace";
import type {
  CreateSandboxSessionInput,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";
import { mapBounded } from "@/fan-out";

/** Create a sandbox container and return a session for it. */
async function createSession(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  input: CreateSandboxSessionInput,
): Promise<SandboxSession> {
  const image =
    input.snapshotId ??
    (await ensureRuntimeImage(
      app,
      input.runtime ?? SANDBOX_RUNTIME,
      input.signal,
    ));
  const container = await createContainer(
    app,
    {
      name: input.name ?? newSandboxName(),
      image,
      timeoutMs: input.timeoutMs,
      persistent: input.persistent ?? false,
      vcpus: input.resources?.vcpus,
      signal: input.signal,
    },
    await egressCaPem(app),
  );
  try {
    if (input.networkPolicy) {
      await applyEgressPolicy(app, container, input.networkPolicy);
    }
  } catch (error) {
    await removeContainer(app, container.name).catch(() => undefined);
    throw error;
  }
  return adaptSession(app, container, input);
}

/** Return a session for a named sandbox container. Start it if it stopped. */
async function getSession(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  input: { name: string } & SandboxSessionOptions,
): Promise<SandboxSession> {
  const container = await getContainer(
    app,
    input.name,
    await egressCaPem(app),
    input.scopeSignal,
  );
  return adaptSession(app, container, input);
}

/** Create the persistent container that runs one Workspace snapshot build. */
async function createWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "config">,
  input: CreateWorkspaceSnapshotBuilderInput,
): Promise<void> {
  await createContainer(
    app,
    {
      name: input.name,
      image: await ensureRuntimeImage(app, input.runtime, input.signal),
      timeoutMs: input.timeoutMs,
      persistent: true,
      vcpus: input.resources?.vcpus,
      signal: input.signal,
    },
    await egressCaPem(app),
  );
}

/**
 * Return the container that runs one Workspace snapshot build.
 *
 * A Docker snapshot is an image that does not depend on its builder. So
 * `snapshot()` removes the builder right after the commit, and the image tag
 * keeps the builder's name. Deleting the builder later removes that tag.
 */
async function getWorkspaceSnapshotBuilder(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  name: string,
  signal?: AbortSignal,
): Promise<WorkspaceSnapshotBuilder> {
  const container = await getContainer(
    app,
    name,
    await egressCaPem(app),
    signal,
  );
  return {
    session: () => adaptSession(app, container),
    startDetachedCommand: (input) =>
      startDetachedCommand(app, container.id, input),
    async getCommand(commandId) {
      return {
        wait: ({ signal: waitSignal }) =>
          waitForDetachedCommand(app, container.id, commandId, waitSignal),
      };
    },
    async snapshot(options) {
      const snapshotId = await commitSnapshot(
        app,
        container.id,
        name,
        options?.signal,
      );
      await removeContainer(app, name);
      return { snapshotId };
    },
  };
}

async function deleteSnapshotTag(
  app: Pick<AppContext, "config">,
  name: string,
): Promise<void> {
  try {
    // `force` removes only the tag while running sandboxes still use the
    // image. Docker frees the image when its last container goes away.
    await dockerRequest(app, {
      method: "DELETE",
      path: `/images/${encodeURIComponent(`${SNAPSHOT_REPOSITORY}:${name}`)}`,
      query: { force: true },
    });
  } catch (error) {
    if (!(error instanceof DockerApiError && error.statusCode === 404)) {
      throw error;
    }
  }
}

/**
 * Remove Workspace builders and the snapshot images tagged with their names.
 *
 * Shared snapshot code calls this when a Workspace snapshot is no longer
 * used. Each name is tried, and the first failure is thrown at the end.
 */
async function deleteWorkspaceSnapshotBuilders(
  app: Pick<AppContext, "config">,
  names: Iterable<string>,
): Promise<void> {
  const failures: unknown[] = [];
  const removeAll = async (name: string) => {
    for (const remove of [removeContainer, deleteSnapshotTag]) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Remove the container before its snapshot tag.
        await remove(app, name);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await mapBounded([...new Set(names)], (name) => removeAll(name));
  if (failures.length > 0) throw failures[0];
}

// Docker sandboxes are for local development. They install only these tools,
// so the snapshot stays small and builds fast. The agent installs other tools
// when it needs them. `spal-release` adds the repository for `ripgrep`.
const DOCKER_SNAPSHOT_PACKAGES = new Set([
  "spal-release",
  "ripgrep",
  "gh",
  "jq",
]);

/**
 * Keep only the small Docker base from the declared runtime dependencies.
 *
 * Postinstall commands are skipped, because they often download large tools.
 * A base package that no plugin declares is not installed.
 */
function selectSnapshotRuntime(runtime: SnapshotRuntime): SnapshotRuntime {
  return {
    dependencies: runtime.dependencies.filter(
      (dependency) =>
        "package" in dependency &&
        DOCKER_SNAPSHOT_PACKAGES.has(dependency.package),
    ),
    postinstall: [],
  };
}

/**
 * Return the local Docker implementation of the sandbox provider contract.
 * Its sandboxes send credentialed egress through `app`.
 */
export function createDockerSandboxProvider(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
): SandboxProvider {
  return {
    errors: dockerSandboxErrors,
    createSession: (input) => createSession(app, input),
    getSession: (input) => getSession(app, input),
    keepRunningUntil: (input) =>
      keepContainerRunningUntil(app, input.name, input.untilMs),
    createWorkspaceSnapshotBuilder: (input) =>
      createWorkspaceSnapshotBuilder(app, input),
    getWorkspaceSnapshotBuilder: (name, signal) =>
      getWorkspaceSnapshotBuilder(app, name, signal),
    deleteWorkspaceSnapshotBuilders: (names) =>
      deleteWorkspaceSnapshotBuilders(app, names),
    selectSnapshotRuntime,
  };
}
