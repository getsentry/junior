import { createHash } from "node:crypto";
import path from "node:path";
import { runNonInteractiveCommand } from "@/chat/sandbox/noninteractive-command";
import {
  SANDBOX_SCRATCH_ROOT,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import * as z from "zod";

export const MAX_SANDBOX_FILE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const SANDBOX_GENERATED_DIR = `${SANDBOX_SCRATCH_ROOT}/gen`;
const MAX_GENERATED_FILENAME_CODE_POINTS = 60;

export const sandboxFileReferenceSchema = z.object({
  path: z
    .string()
    .min(1)
    .describe(
      "Exact source path of an existing sandbox file. Preserve paths returned by other tools unchanged; do not move or rewrite them before sending.",
    ),
  filename: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "Optional filename override shown to the recipient. Null is treated as omitted.",
    ),
  mime_type: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("Optional MIME type override. Null is treated as omitted."),
  bytes: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .optional()
    .describe(
      "Optional known file size returned by a producing tool. Null is treated as omitted; sending tools validate the file contents directly.",
    ),
});

export type SandboxFileReferenceInput = z.input<
  typeof sandboxFileReferenceSchema
>;

type WithoutNull<T> = {
  [Key in keyof T]: Exclude<T[Key], null>;
};

export type SandboxFileMaterializationInput = WithoutNull<
  Omit<z.output<typeof sandboxFileReferenceSchema>, "bytes">
>;

export const generatedFileRefSchema = sandboxFileReferenceSchema
  .extend({
    filename: z.string().min(1),
    mime_type: z.string().min(1).optional(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();

export type GeneratedFileRef = z.output<typeof generatedFileRefSchema>;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".log": "text/plain",
};

export interface SandboxFileUpload {
  bytes: number;
  data: Buffer;
  filename: string;
  mimeType: string;
  path: string;
}

export class SandboxFileNotFoundError extends ToolInputError {
  readonly path: string;

  constructor(path: string) {
    super(`failed to read file: ${path}`);
    this.path = path;
  }
}

export function normalizeSandboxPath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) {
    throw new ToolInputError(
      "path is required. Set path to a file path in the sandbox.",
    );
  }

  if (path.posix.isAbsolute(trimmed)) {
    return trimmed;
  }

  return path.posix.join(SANDBOX_WORKSPACE_ROOT, trimmed);
}

function sanitizeFilename(
  value: string | undefined,
  fallbackPath: string,
): string {
  const candidate = (value ?? "").trim();
  if (candidate) {
    const base = path.posix.basename(candidate);
    if (base && base !== "." && base !== "..") {
      return base;
    }
  }

  const derived = path.posix.basename(fallbackPath);
  if (derived && derived !== "." && derived !== "..") {
    return derived;
  }

  return "attachment.bin";
}

function capFilename(filename: string): string {
  const codePoints = Array.from(filename);
  if (codePoints.length <= MAX_GENERATED_FILENAME_CODE_POINTS) {
    return filename;
  }
  const ext = Array.from(path.posix.extname(filename));
  const keepExt = ext.length < MAX_GENERATED_FILENAME_CODE_POINTS / 2;
  const stemLength =
    MAX_GENERATED_FILENAME_CODE_POINTS - (keepExt ? ext.length : 0);
  return [...codePoints.slice(0, stemLength), ...(keepExt ? ext : [])].join("");
}

export function sandboxGeneratedFilePath(
  content: Uint8Array,
  filename: string,
): string {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 12);
  return path.posix.join(
    SANDBOX_GENERATED_DIR,
    hash,
    capFilename(sanitizeFilename(filename, "file.bin")),
  );
}

export function inferMimeType(
  filename: string,
  explicitMimeType?: string,
): string {
  const explicit = explicitMimeType?.trim();
  if (explicit) {
    return explicit;
  }

  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

async function detectMimeType(
  workspace: SandboxWorkspace,
  targetPath: string,
): Promise<string | undefined> {
  try {
    const result = await runNonInteractiveCommand(workspace, {
      cmd: "file",
      args: ["--mime-type", "-b", targetPath],
    });
    if (result.exitCode !== 0) {
      return undefined;
    }
    const value = result.stdout.trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export async function readSandboxFileUpload(
  workspace: SandboxWorkspace,
  input: SandboxFileMaterializationInput,
): Promise<SandboxFileUpload> {
  const targetPath = normalizeSandboxPath(input.path);
  const fileBuffer = await workspace.readFileToBuffer({ path: targetPath });
  if (!fileBuffer) {
    throw new SandboxFileNotFoundError(targetPath);
  }

  if (fileBuffer.byteLength === 0) {
    throw new ToolInputError(
      `file is empty: ${targetPath}. Write content to the file first.`,
    );
  }

  if (fileBuffer.byteLength > MAX_SANDBOX_FILE_UPLOAD_BYTES) {
    throw new ToolInputError(
      `file exceeds ${MAX_SANDBOX_FILE_UPLOAD_BYTES} bytes: ${targetPath} (${fileBuffer.byteLength} bytes). Make the file smaller, or split it into smaller files.`,
    );
  }

  const resolvedFilename = sanitizeFilename(input.filename, targetPath);
  const detectedMimeType = await detectMimeType(workspace, targetPath);
  const resolvedMimeType = inferMimeType(
    resolvedFilename,
    input.mime_type ?? detectedMimeType,
  );

  return {
    bytes: fileBuffer.byteLength,
    data: fileBuffer,
    filename: resolvedFilename,
    mimeType: resolvedMimeType,
    path: targetPath,
  };
}
