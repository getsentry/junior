import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pLimit from "p-limit";
import {
  SANDBOX_DATA_ROOT,
  SANDBOX_SKILLS_ROOT,
  sandboxSkillDir,
} from "@/chat/sandbox/paths";
import { throwSandboxOperationError } from "@/chat/sandbox/errors";
import type { SetSpanAttributes } from "@/chat/logging";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import type { SkillMetadata } from "@/chat/skills";
import { FAN_OUT_CONCURRENCY } from "@/fan-out";

interface SkillSyncFile {
  path: string;
  content: Buffer;
}

/**
 * Digest of the last complete skill sync. It lives under the skills root, so
 * removing that directory also forces a full sync.
 */
const SKILL_SYNC_DIGEST_PATH = `${SANDBOX_SKILLS_ROOT}/.sync-digest`;

function toPosixRelative(base: string, absolute: string): string {
  return path.relative(base, absolute).split(path.sep).join("/");
}

async function listFilesRecursive(root: string): Promise<string[]> {
  const queue: string[] = [root];
  const files: string[] = [];

  while (queue.length > 0) {
    const dir = queue.shift() as string;
    // oxlint-disable-next-line no-await-in-loop -- Walk directories in sorted order, so the file list is stable.
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(absolute);
      } else if (entry.isFile()) {
        files.push(absolute);
      }
    }
  }

  return files;
}

async function buildSkillSyncFiles(
  availableSkills: SkillMetadata[],
  referenceFiles?: string[],
): Promise<SkillSyncFile[]> {
  const limit = pLimit(FAN_OUT_CONCURRENCY);
  const listed = await Promise.all(
    availableSkills.map((skill) =>
      limit(async () => ({
        files: await listFilesRecursive(skill.skillPath),
        skill,
      })),
    ),
  );
  const skillSources = listed.flatMap(({ files, skill }) =>
    files.flatMap((absoluteFile) => {
      const relative = toPosixRelative(skill.skillPath, absoluteFile);
      return !relative || relative.startsWith("..")
        ? []
        : [
            {
              absoluteFile,
              path: `${sandboxSkillDir(skill.name)}/${relative}`,
            },
          ];
    }),
  );
  const referenceSources = (referenceFiles ?? []).map((absoluteFile) => ({
    absoluteFile,
    path: `${SANDBOX_DATA_ROOT}/${path.basename(absoluteFile)}`,
  }));
  const read = (source: { absoluteFile: string; path: string }) =>
    limit(async (): Promise<SkillSyncFile> => ({
      path: source.path,
      content: await fs.readFile(source.absoluteFile),
    }));
  const [skillFiles, referenceContents] = await Promise.all([
    Promise.all(skillSources.map(read)),
    Promise.all(referenceSources.map(read)),
  ]);
  const index = {
    skills: availableSkills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      root: sandboxSkillDir(skill.name),
    })),
  };

  return [
    ...skillFiles,
    {
      path: `${SANDBOX_SKILLS_ROOT}/index.json`,
      content: Buffer.from(JSON.stringify(index), "utf8"),
    },
    ...referenceContents,
  ];
}

/** Resolve a virtual sandbox skill path back to the host filesystem when no sandbox exists yet. */
export function resolveHostSkillPath(
  availableSkills: SkillMetadata[],
  sandboxPath: string,
): string | null {
  const normalizedPath = path.posix.normalize(sandboxPath.trim());

  for (const skill of availableSkills) {
    const virtualRoot = sandboxSkillDir(skill.name);
    if (
      normalizedPath !== virtualRoot &&
      !normalizedPath.startsWith(`${virtualRoot}/`)
    ) {
      continue;
    }

    const relativePath = path.posix.relative(virtualRoot, normalizedPath);
    if (!relativePath || relativePath.startsWith("../")) {
      return null;
    }

    const hostRoot = path.resolve(skill.skillPath);
    const hostPath = path.resolve(hostRoot, ...relativePath.split("/"));
    if (
      hostPath !== hostRoot &&
      !hostPath.startsWith(`${hostRoot}${path.sep}`)
    ) {
      return null;
    }

    return hostPath;
  }

  return null;
}

/** Resolve a virtual sandbox data path back to the host filesystem when no sandbox exists yet. */
export function resolveHostDataPath(
  referenceFiles: string[],
  sandboxPath: string,
): string | null {
  const normalizedPath = path.posix.normalize(sandboxPath.trim());
  if (
    normalizedPath !== SANDBOX_DATA_ROOT &&
    !normalizedPath.startsWith(`${SANDBOX_DATA_ROOT}/`)
  ) {
    return null;
  }

  const relativePath = path.posix.relative(SANDBOX_DATA_ROOT, normalizedPath);
  if (
    !relativePath ||
    relativePath.startsWith("../") ||
    relativePath.includes("/")
  ) {
    return null;
  }

  for (const hostFile of referenceFiles) {
    if (path.basename(hostFile) === relativePath) {
      return hostFile;
    }
  }

  return null;
}

/** Detect missing host-backed skill files so reads can fall back to the sandbox copy. */
export function isHostFileMissingError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === "ENOENT",
  );
}

function skillSyncDigest(files: SkillSyncFile[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(file.content.length));
    hash.update("\0");
    hash.update(file.content);
  }
  return hash.digest("hex");
}

async function readSkillSyncDigest(
  sandbox: Pick<SandboxSession, "readFileToBuffer">,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const content = await sandbox.readFileToBuffer(
    { path: SKILL_SYNC_DIGEST_PATH },
    { signal },
  );
  return content ? content.toString("utf8").trim() : undefined;
}

/**
 * Copy the current skill set and reference files into a sandbox.
 *
 * A reused sandbox skips the copy when its digest matches the files to write.
 */
export async function syncSkillsToSandbox(params: {
  sandbox: Pick<SandboxSession, "readFileToBuffer" | "writeFiles">;
  skills: SkillMetadata[];
  referenceFiles?: string[];
  signal?: AbortSignal | undefined;
  withSpan: <T>(
    name: string,
    op: string,
    attributes: Record<string, unknown>,
    callback: (setSpanAttributes: SetSpanAttributes) => Promise<T>,
  ) => Promise<T>;
}): Promise<void> {
  await params.withSpan(
    "sandbox.sync_skills",
    "sandbox.sync",
    {
      "app.sandbox.skills_count": params.skills.length,
    },
    async (setSpanAttributes) => {
      const filesToWrite = await buildSkillSyncFiles(
        params.skills,
        params.referenceFiles,
      );
      params.signal?.throwIfAborted();
      const digest = skillSyncDigest(filesToWrite);
      if (
        (await readSkillSyncDigest(params.sandbox, params.signal)) === digest
      ) {
        setSpanAttributes({ "app.sandbox.sync.skipped": true });
        return;
      }
      setSpanAttributes({ "app.sandbox.sync.skipped": false });
      const bytesWritten = filesToWrite.reduce(
        (total, file) => total + file.content.length,
        0,
      );

      await params.withSpan(
        "sandbox.sync_writeFiles",
        "sandbox.sync.write",
        {
          "app.sandbox.sync.files_written": filesToWrite.length,
          "app.sandbox.sync.bytes_written": bytesWritten,
        },
        async () => {
          try {
            // One upload holds every file. The write creates missing parent
            // directories as the sandbox user, so no mkDir call is needed.
            // The digest goes last, so a copy that stops early leaves the
            // old digest and the next sync copies everything again.
            await params.sandbox.writeFiles(
              [
                ...filesToWrite,
                {
                  path: SKILL_SYNC_DIGEST_PATH,
                  content: Buffer.from(digest, "utf8"),
                },
              ],
              { signal: params.signal },
            );
          } catch (error) {
            throwSandboxOperationError("sandbox writeFiles", error, true);
          }
        },
      );
    },
  );
}
