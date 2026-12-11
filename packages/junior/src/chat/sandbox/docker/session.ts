import type { AppContext } from "@/app/context-types";
import path from "node:path";
import {
  DockerApiError,
  dockerJson,
  dockerRequest,
  dockerStream,
} from "@/chat/sandbox/docker/api";
import {
  keepDeadlineAtLeast,
  SANDBOX_FILE_OWNER,
  stopContainer,
  type SandboxContainer,
} from "@/chat/sandbox/docker/container";
import { applyEgressPolicy } from "@/chat/sandbox/docker/egress";
import { dockerSandboxErrors } from "@/chat/sandbox/docker/errors";
import { runRawExec, runSandboxCommand } from "@/chat/sandbox/docker/exec";
import { DOCKER_SANDBOX_LABEL } from "@/chat/sandbox/docker/settings";
import { packTar, tarFileStream, unpackFirstFile } from "@/chat/sandbox/tar";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type {
  SandboxFileStream,
  SandboxFileSystem,
  SandboxSession,
  SandboxSessionOptions,
} from "@/chat/sandbox/workspace";

// Module overview: Junior's `SandboxSession` contract on top of one running
// sandbox container. Commands use Docker exec. Files use Docker's archive API.

/** Image repository for every snapshot that this provider captures. */
export const SNAPSHOT_REPOSITORY = "junior-sandbox-snapshot";
/** Go's `os.ModeDir` bit in Docker's path stat header. */
const MODE_DIR = 2 ** 31;

function absolute(filePath: string, cwd?: string): string {
  return path.posix.resolve(cwd ?? SANDBOX_WORKSPACE_ROOT, filePath);
}

function notFound(filePath: string): Error {
  return Object.assign(
    new Error(`ENOENT: no such file or directory, '${filePath}'`),
    { code: "ENOENT" },
  );
}

async function readFile(
  app: Pick<AppContext, "config">,
  id: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  try {
    const archive = await dockerRequest(app, {
      path: `/containers/${id}/archive`,
      query: { path: filePath },
      signal,
    });
    return unpackFirstFile(archive);
  } catch (error) {
    if (error instanceof DockerApiError && error.statusCode === 404) {
      return null;
    }
    throw error;
  }
}

async function writeFiles(
  app: Pick<AppContext, "config">,
  id: string,
  files: Array<{ content: string | Uint8Array; mode?: number; path: string }>,
  signal?: AbortSignal,
): Promise<void> {
  const entries = files.map((file) => ({
    path: absolute(file.path),
    content:
      typeof file.content === "string"
        ? Buffer.from(file.content)
        : file.content,
    mode: file.mode ?? 0o644,
  }));
  // Create parent directories as the sandbox user, like a Vercel Sandbox
  // write. Docker would create missing parents as root.
  const parents = [
    ...new Set(entries.map((entry) => path.posix.dirname(entry.path))),
  ];
  await runRawExec(app, id, { cmd: ["mkdir", "-p", ...parents] }, signal);
  await dockerRequest(app, {
    method: "PUT",
    path: `/containers/${id}/archive`,
    query: { path: "/" },
    body: packTar(
      entries.map((entry) => ({
        ...entry,
        path: entry.path.replace(/^\/+/, ""),
        uid: SANDBOX_FILE_OWNER.uid,
        gid: SANDBOX_FILE_OWNER.gid,
      })),
    ),
    signal,
  });
}

async function writeFileStream(
  app: Pick<AppContext, "config">,
  id: string,
  file: SandboxFileStream,
  signal?: AbortSignal,
): Promise<void> {
  const target = absolute(file.path);
  // Create parent directories as the sandbox user, as `writeFiles` does.
  await runRawExec(
    app,
    id,
    { cmd: ["mkdir", "-p", path.posix.dirname(target)] },
    signal,
  );
  await dockerRequest(app, {
    method: "PUT",
    path: `/containers/${id}/archive`,
    query: { path: "/" },
    body: tarFileStream({
      bytes: file.bytes,
      content: file.content,
      gid: SANDBOX_FILE_OWNER.gid,
      mode: file.mode ?? 0o644,
      path: target.replace(/^\/+/, ""),
      uid: SANDBOX_FILE_OWNER.uid,
    }),
    signal,
  });
}

async function statMode(
  app: Pick<AppContext, "config">,
  id: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const response = await dockerStream(app, {
    method: "HEAD",
    path: `/containers/${id}/archive`,
    query: { path: filePath },
    signal,
  });
  response.resume();
  if (response.statusCode === 404) return null;
  const header = response.headers["x-docker-container-path-stat"];
  if ((response.statusCode ?? 0) >= 400 || typeof header !== "string") {
    throw new DockerApiError(
      response.statusCode ?? 0,
      `stat ${filePath} failed`,
    );
  }
  const stat = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    mode: number;
  };
  return stat.mode;
}

function fileSystem(
  app: Pick<AppContext, "config">,
  id: string,
): SandboxFileSystem {
  return {
    async readFile(filePath, options) {
      const target = absolute(filePath);
      const content = await readFile(app, id, target, options.signal);
      if (!content) throw notFound(target);
      return content.toString(options.encoding);
    },
    async writeFile(filePath, content, options) {
      await writeFiles(
        app,
        id,
        [
          {
            path: filePath,
            content: Buffer.from(content, options?.encoding ?? "utf8"),
          },
        ],
        options?.signal,
      );
    },
    async readdir(filePath, options) {
      const target = absolute(filePath);
      const result = await runRawExec(
        app,
        id,
        {
          cmd: [
            "find",
            target,
            "-mindepth",
            "1",
            "-maxdepth",
            "1",
            "-printf",
            "%f\\0",
          ],
        },
        options?.signal,
      );
      if (result.exitCode !== 0) throw notFound(target);
      return result.stdout.split("\0").filter(Boolean);
    },
    async stat(filePath, options) {
      const target = absolute(filePath);
      const mode = await statMode(app, id, target, options?.signal);
      if (mode === null) throw notFound(target);
      return { isDirectory: () => mode >= MODE_DIR };
    },
  };
}

/** Commit the container to a local image and return the image id. */
export async function commitSnapshot(
  app: Pick<AppContext, "config">,
  id: string,
  tag: string,
  signal?: AbortSignal,
): Promise<string> {
  const committed = await dockerJson<{ Id: string }>(app, {
    method: "POST",
    path: "/commit",
    query: {
      container: id,
      repo: SNAPSHOT_REPOSITORY,
      tag,
      changes: `LABEL ${DOCKER_SANDBOX_LABEL}=snapshot`,
    },
    signal,
  });
  return committed.Id;
}

/** Junior's sandbox session contract for one running sandbox container. */
export function adaptSession(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  container: SandboxContainer,
  options?: SandboxSessionOptions,
): SandboxSession {
  const { id } = container;
  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    options?.scopeSignal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      if (dockerSandboxErrors.isUnavailable(error)) {
        options?.onUnavailable?.(id);
      }
      throw error;
    }
  };
  const fs = fileSystem(app, id);
  const wrapped: SandboxFileSystem = {
    readFile: (filePath, readOptions) =>
      run(() => fs.readFile(filePath, readOptions)),
    writeFile: (filePath, content, writeOptions) =>
      run(() => fs.writeFile(filePath, content, writeOptions)),
    readdir: (filePath, readOptions) =>
      run(() => fs.readdir(filePath, readOptions)),
    stat: (filePath, statOptions) => run(() => fs.stat(filePath, statOptions)),
  };

  return {
    sandboxId: container.name,
    sessionId: id,
    // A restarted container keeps its id, so a new id is a new container.
    keepsFilesAcrossSessions: false,
    startedAtMs: container.startedAtMs,
    fs: wrapped,
    keepRunningUntil: (untilMs) =>
      run(() => keepDeadlineAtLeast(app, id, untilMs)),
    mkDir: (dirPath) =>
      run(async () => {
        const target = absolute(dirPath);
        const result = await runRawExec(app, id, { cmd: ["mkdir", target] });
        if (result.exitCode !== 0) {
          throw new Error(`mkdir ${target} failed: ${result.stderr.trim()}`);
        }
      }),
    readFileToBuffer: (input, callOptions) =>
      run(() =>
        readFile(app, id, absolute(input.path, input.cwd), callOptions?.signal),
      ),
    runCommand: (input) =>
      run(() =>
        runSandboxCommand(app, id, {
          ...input,
          cwd: input.cwd ?? SANDBOX_WORKSPACE_ROOT,
          signal: input.signal ?? options?.scopeSignal,
        }),
      ),
    snapshot: (snapshotOptions) =>
      run(async () => ({
        snapshotId: await commitSnapshot(
          app,
          id,
          container.name,
          snapshotOptions?.signal,
        ),
      })),
    stop: () => run(() => stopContainer(app, container)),
    update: (params, callOptions) =>
      run(async () => {
        callOptions?.signal?.throwIfAborted();
        if (params.networkPolicy) {
          await applyEgressPolicy(app, container, params.networkPolicy);
        }
      }),
    writeFiles: (files, callOptions) =>
      run(() => writeFiles(app, id, files, callOptions?.signal)),
    writeFileStream: (file, callOptions) =>
      run(() => writeFileStream(app, id, file, callOptions?.signal)),
  };
}
