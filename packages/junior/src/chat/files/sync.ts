import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import * as z from "zod";
import { bufferBody, type AttachmentStorage } from "@/chat/attachments/storage";
import { logException, logWarn } from "@/chat/logging";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";
import { inferMimeType } from "@/chat/sandbox/file-uploads";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorFiles } from "@/db/schema";

const FILES_DIR = "files";

const MAX_FILES = 200;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = "larger than 10 MB";
const OVER_TOTAL = "over the 50 MB total limit";
const SAVE_TOOLS = new Set(["bash", "editFile", "writeFile"]);

const LIST_SCRIPT = `if [ -d ${FILES_DIR} ] && [ ! -L ${FILES_DIR} ]; then find -P ${FILES_DIR} -type f -printf '%s\\t%C@\\t%P\\0'; fi`;

interface FileStat {
  bytes: number;
  changedAt: string;
}

interface ListedFile extends FileStat {
  path: string;
}

export interface FileSync {
  afterToolCall(
    toolName: string,
    workspace: SandboxWorkspace,
  ): Promise<string | undefined>;
  restore(workspace: SandboxWorkspace): Promise<void>;
}

function safeFilePath(value: string): string | undefined {
  if (!value || value.includes("\0") || path.posix.isAbsolute(value)) {
    return undefined;
  }
  const normalized = path.posix.normalize(value);
  if (
    normalized !== value ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return undefined;
  }
  return normalized;
}

function sandboxPath(relativePath: string): string {
  return `${FILES_DIR}/${relativePath}`;
}

function storageKey(conversationId: string, sha256: string): string {
  return `conversations/${conversationId}/artifacts/${sha256}`;
}

async function runChecked(
  workspace: SandboxWorkspace,
  action: string,
  cmd: string,
  args: string[],
): Promise<string> {
  const result = await workspace.runCommand({
    cmd,
    args,
    cwd: SANDBOX_WORKSPACE_ROOT,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Failed to ${action}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

const LEGACY_FILES_DIR = "artifacts";
const LINK_LEGACY_SCRIPT = [
  "set -e",
  `if [ -d ${LEGACY_FILES_DIR} ] && [ ! -L ${LEGACY_FILES_DIR} ] && [ ! -e ${FILES_DIR} ] && [ ! -L ${FILES_DIR} ]; then mv ${LEGACY_FILES_DIR} ${FILES_DIR}; fi`,
  `[ -e ${LEGACY_FILES_DIR} ] || [ -L ${LEGACY_FILES_DIR} ] || ln -s ${FILES_DIR} ${LEGACY_FILES_DIR}`,
].join("\n");

async function linkLegacyFilesDir(workspace: SandboxWorkspace): Promise<void> {
  await runChecked(workspace, "link legacy files directory", "sh", [
    "-c",
    LINK_LEGACY_SCRIPT,
  ]);
}

async function listSavedFiles(
  workspace: SandboxWorkspace,
): Promise<ListedFile[]> {
  const stdout = await runChecked(workspace, "list files", "sh", [
    "-c",
    LIST_SCRIPT,
  ]);
  return stdout
    .split("\0")
    .filter(Boolean)
    .flatMap((record) => {
      const [bytes, changedAt, ...rest] = record.split("\t");
      return bytes && changedAt && rest.length > 0
        ? [{ bytes: Number(bytes), changedAt, path: rest.join("\t") }]
        : [];
    });
}

async function hashSavedFiles(
  workspace: SandboxWorkspace,
  paths: string[],
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  const stdout = await runChecked(workspace, "hash files", "sha256sum", [
    "-z",
    "--",
    ...paths.map(sandboxPath),
  ]);
  const prefix = `${FILES_DIR}/`;
  return new Map(
    stdout
      .split("\0")
      .filter(Boolean)
      .map((line) => [line.slice(66).slice(prefix.length), line.slice(0, 64)]),
  );
}

const structuredResultSchema = z.object({
  content: z.unknown().optional(),
  details: z.looseObject({}),
});

export function withFileNote(result: unknown, note: string): unknown {
  const parsed = structuredResultSchema.safeParse(result);
  if (!parsed.success) return result;
  const { content, details } = parsed.data;
  const rest: unknown[] = Array.isArray(content) ? content.slice(1) : [];
  const output = makeStructuredToolOutput({
    ...details,
    files_note: note,
  });
  return { ...output, content: [...output.content, ...rest] };
}

export function createFileSync(args: {
  conversationId: string;
  db: JuniorSqlDatabase;
  storage: Pick<AttachmentStorage, "get" | "put">;
}): FileSync {
  const { conversationId, db, storage } = args;
  let known: Map<string, FileStat> | undefined;
  let pending: Promise<unknown> = Promise.resolve();
  let restoreNote: string | undefined;

  const liveRows = async () =>
    await db
      .db()
      .select({
        bytes: juniorFiles.bytes,
        path: juniorFiles.path,
        sha256: juniorFiles.sha256,
        storageKey: juniorFiles.storageKey,
      })
      .from(juniorFiles)
      .where(
        and(
          eq(juniorFiles.conversationId, conversationId),
          isNotNull(juniorFiles.path),
          isNull(juniorFiles.deleteRequestedAt),
        ),
      );

  const saveFile = async (
    file: ListedFile,
    body: Buffer,
    savedSha: string | undefined,
    storedShas: Set<string>,
  ) => {
    const sha256 = createHash("sha256").update(body).digest("hex");
    if (sha256 === savedSha) return;
    const key = storageKey(conversationId, sha256);
    const contentType = inferMimeType(file.path);
    if (!storedShas.has(sha256)) {
      await storage.put({
        body: bufferBody(body),
        bytes: body.byteLength,
        contentType,
        key,
      });
      storedShas.add(sha256);
    }
    const values = {
      bytes: body.byteLength,
      contentType,
      deleteRequestedAt: null,
      ext: path.posix.extname(file.path).slice(1).toLowerCase(),
      sha256,
      storageKey: key,
    };
    await db
      .db()
      .insert(juniorFiles)
      .values({
        ...values,
        conversationId,
        createdAt: new Date(),
        id: randomUUID(),
        path: file.path,
        visibility: "conversation",
      })
      .onConflictDoUpdate({
        target: [juniorFiles.conversationId, juniorFiles.path],
        set: values,
      });
  };

  const save = async (
    workspace: SandboxWorkspace,
    previous: Map<string, FileStat>,
  ): Promise<string | undefined> => {
    const listed = (await listSavedFiles(workspace)).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    const isUnchanged = (file: ListedFile) => {
      const stat = previous.get(file.path);
      return stat?.bytes === file.bytes && stat.changedAt === file.changedAt;
    };
    const next = new Map<string, FileStat>();
    let count = 0;
    let totalBytes = 0;
    for (const file of listed.filter(isUnchanged)) {
      next.set(file.path, { bytes: file.bytes, changedAt: file.changedAt });
      count += 1;
      totalBytes += file.bytes;
    }
    const unchangedBytes = totalBytes;

    const keepKnown = (filePath: string) => {
      if (previous.has(filePath))
        next.set(filePath, { bytes: -1, changedAt: "" });
    };
    const skipped: string[] = [];
    const accepted: ListedFile[] = [];
    for (const file of listed.filter((item) => !isUnchanged(item))) {
      const reason = !safeFilePath(file.path)
        ? "unsupported path"
        : file.bytes > MAX_FILE_BYTES
          ? TOO_LARGE
          : count >= MAX_FILES
            ? "over the 200 file limit"
            : totalBytes + file.bytes > MAX_TOTAL_BYTES
              ? OVER_TOTAL
              : undefined;
      if (reason) {
        skipped.push(`${sandboxPath(file.path)} (${reason})`);
        keepKnown(file.path);
        continue;
      }
      accepted.push(file);
      count += 1;
      totalBytes += file.bytes;
    }

    const listedPaths = new Set(listed.map((file) => file.path));
    const removed = [...previous.keys()].filter(
      (filePath) => !listedPaths.has(filePath),
    );
    if (accepted.length === 0 && removed.length === 0) {
      known = next;
      return skippedNote(skipped);
    }

    let budget = MAX_TOTAL_BYTES - unchangedBytes;
    const rows = await liveRows();
    const savedShas = new Map(rows.map((row) => [row.path, row.sha256]));
    const storedShas = new Set(rows.map((row) => row.sha256));
    for (const file of accepted) {
      // oxlint-disable-next-line no-await-in-loop -- One file in memory at a time keeps a 50 MB save bounded.
      const body = await workspace.readFileToBuffer({
        path: sandboxPath(file.path),
      });
      if (!body) {
        keepKnown(file.path);
        continue;
      }
      const reason =
        body.byteLength > MAX_FILE_BYTES
          ? TOO_LARGE
          : body.byteLength > budget
            ? OVER_TOTAL
            : undefined;
      if (reason) {
        skipped.push(`${sandboxPath(file.path)} (${reason})`);
        keepKnown(file.path);
        continue;
      }
      budget -= body.byteLength;
      // oxlint-disable-next-line no-await-in-loop -- See the read above.
      await saveFile(file, body, savedShas.get(file.path), storedShas);
      next.set(file.path, { bytes: file.bytes, changedAt: file.changedAt });
    }
    if (removed.length > 0) {
      await db
        .db()
        .update(juniorFiles)
        .set({ deleteRequestedAt: new Date() })
        .where(
          and(
            eq(juniorFiles.conversationId, conversationId),
            inArray(juniorFiles.path, removed),
            isNull(juniorFiles.deleteRequestedAt),
          ),
        );
    }
    known = next;
    return skippedNote(skipped);
  };

  const restoreFiles = async (
    workspace: SandboxWorkspace,
  ): Promise<Map<string, FileStat>> => {
    const rows = await liveRows();
    if (rows.length === 0) return new Map();
    await linkLegacyFilesDir(workspace);
    const listed = new Map(
      (await listSavedFiles(workspace)).map((file) => [file.path, file]),
    );
    const hashes = await hashSavedFiles(
      workspace,
      rows.flatMap((row) =>
        row.path && listed.get(row.path)?.bytes === row.bytes ? [row.path] : [],
      ),
    );
    const restored = new Map<string, FileStat>();
    const written: string[] = [];
    for (const row of rows) {
      const relativePath = row.path && safeFilePath(row.path);
      if (!relativePath) continue;
      const present = listed.get(relativePath);
      if (present && hashes.get(relativePath) === row.sha256) {
        restored.set(relativePath, present);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- One file in memory at a time.
      const body = await storage.get(row.storageKey);
      if (!body) {
        logWarn("file.restore.skipped", {
          "app.conversation.id": conversationId,
          "error.type": "object_missing",
        });
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- See the read above.
      const content = Buffer.from(await new Response(body).arrayBuffer());
      // oxlint-disable-next-line no-await-in-loop -- See the read above.
      await workspace.writeFiles([
        { content, path: sandboxPath(relativePath) },
      ]);
      written.push(relativePath);
    }
    if (written.length > 0) {
      const relisted = new Map(
        (await listSavedFiles(workspace)).map((file) => [file.path, file]),
      );
      for (const relativePath of written) {
        const file = relisted.get(relativePath);
        if (file) restored.set(relativePath, file);
      }
    }
    return new Map(
      [...restored].map(([relativePath, file]) => [
        relativePath,
        { bytes: file.bytes, changedAt: file.changedAt },
      ]),
    );
  };

  return {
    async afterToolCall(toolName, workspace) {
      const notice = restoreNote;
      restoreNote = undefined;
      if (!SAVE_TOOLS.has(toolName) || !known) return notice;
      const run = pending.then(async () => {
        if (!known) return undefined;
        try {
          return await save(workspace, known);
        } catch (error) {
          logException(error, "file.save.failed", {
            "app.conversation.id": conversationId,
          });
          return `Files in ${FILES_DIR}/ were not saved because the save failed. The save runs again after the next bash, writeFile, or editFile call.`;
        }
      });
      pending = run;
      const saved = await run;
      return notice && saved ? `${notice}\n\n${saved}` : (notice ?? saved);
    },

    async restore(workspace) {
      known = new Map();
      restoreNote = undefined;
      try {
        known = await restoreFiles(workspace);
      } catch (error) {
        logException(error, "file.restore.failed", {
          "app.conversation.id": conversationId,
        });
        restoreNote = `Saved files in ${FILES_DIR}/ could not be restored to this Sandbox, so some may be missing. Their saved copies are kept.`;
      }
    },
  };
}

function skippedNote(skipped: string[]): string | undefined {
  if (skipped.length === 0) return undefined;
  return [
    `These files in ${FILES_DIR}/ were not saved, so they will be lost when the Sandbox stops. A copy saved earlier stays as it was. Limits: ${MAX_FILES} files, 10 MB per file, 50 MB in total.`,
    ...skipped.map((entry) => `- ${entry}`),
  ].join("\n");
}
