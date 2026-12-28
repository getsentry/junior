import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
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
import type {
  CreateWorkspaceSnapshotBuilderInput,
  SandboxProvider,
  SnapshotRuntime,
  WorkspaceSnapshotBuilder,
} from "@/chat/sandbox/provider-types";
import type {
  CreateSandboxSessionInput,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";
import { mapBounded } from "@/fan-out";

async function createSession(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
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

async function getSession(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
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

async function createWorkspaceSnapshotBuilder(
  app: Pick<BaseContext, "config">,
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

async function getWorkspaceSnapshotBuilder(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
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
  app: Pick<BaseContext, "config">,
  name: string,
): Promise<void> {
  try {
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

async function deleteWorkspaceSnapshotBuilders(
  app: Pick<BaseContext, "config">,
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

const DOCKER_SNAPSHOT_PACKAGES = new Set(["ripgrep", "gh", "jq"]);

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

export function createDockerSandboxProvider(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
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
