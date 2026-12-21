export type SandboxNetworkPolicy =
  | "allow-all"
  | {
      credentialEgress?: { credentialToken: string; domains: string[] };
      traceHeaders?: { domains: string[]; headers: Record<string, string> };
    };

export interface SandboxCommandResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

export interface SandboxCommandInput {
  args?: string[];
  cmd: string;
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal | undefined;
  sudo?: boolean;
  timeoutMs?: number;
}

export interface SandboxFileStat {
  isDirectory(): boolean;
}

export interface SandboxFileSystem {
  readFile(
    filePath: string,
    options: { encoding: BufferEncoding; signal?: AbortSignal },
  ): Promise<string>;
  writeFile(
    filePath: string,
    content: string,
    options?: { encoding?: BufferEncoding; signal?: AbortSignal },
  ): Promise<void>;
  readdir(
    filePath: string,
    options?: { signal?: AbortSignal },
  ): Promise<string[]>;
  stat(
    filePath: string,
    options?: { signal?: AbortSignal },
  ): Promise<SandboxFileStat>;
}

export function bindSandboxFileSystem(
  fs: SandboxFileSystem,
  signal?: AbortSignal,
): SandboxFileSystem {
  if (!signal) {
    return fs;
  }

  return {
    readFile(filePath, options) {
      signal.throwIfAborted();
      return fs.readFile(filePath, { ...options, signal });
    },
    writeFile(filePath, content, options) {
      signal.throwIfAborted();
      return fs.writeFile(filePath, content, { ...options, signal });
    },
    readdir(filePath) {
      signal.throwIfAborted();
      return fs.readdir(filePath, { signal });
    },
    stat(filePath) {
      signal.throwIfAborted();
      return fs.stat(filePath, { signal });
    },
  };
}

export interface SandboxFileStream {
  bytes: number;
  open(): Promise<ReadableStream<Uint8Array>>;
  path: string;
}

export interface SandboxWorkspace {
  createPreview?(port: number): Promise<string>;
  previewUrls?(): string[];
  activeSandboxId?(): Promise<string>;
  readFileToBuffer(input: {
    cwd?: string;
    path: string;
  }): Promise<Buffer | null | undefined>;
  runCommand(input: SandboxCommandInput): Promise<SandboxCommandResult>;
  writeFiles(
    files: Array<{
      content: string | Uint8Array;
      mode?: number;
      path: string;
    }>,
  ): Promise<void>;
  writeFileStream(file: SandboxFileStream): Promise<void>;
}

export interface SandboxSession extends SandboxWorkspace {
  readonly sandboxId: string;
  readonly sessionId: string;
  readonly keepsFilesAcrossSessions: boolean;
  readonly startedAtMs: number;
  readonly fs: SandboxFileSystem;
  keepRunningUntil(untilMs: number): Promise<void>;
  mkDir(path: string): Promise<void>;
  readFileToBuffer(
    input: { cwd?: string; path: string },
    options?: { signal?: AbortSignal | undefined },
  ): Promise<Buffer | null | undefined>;
  snapshot(options?: {
    signal?: AbortSignal | undefined;
  }): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
  update(
    params: { networkPolicy?: SandboxNetworkPolicy; persistent?: boolean },
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
  writeFiles(
    files: Array<{
      content: string | Uint8Array;
      mode?: number;
      path: string;
    }>,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
  writeFileStream(
    file: SandboxFileStream,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
}

export interface SandboxSessionOptions {
  onUnavailable?: (sessionId: string) => void;
  scopeSignal?: AbortSignal | undefined;
}

export interface CreateSandboxSessionInput extends SandboxSessionOptions {
  name?: string;
  persistent?: boolean;
  runtime?: string;
  snapshotId?: string;
  timeoutMs: number;
  networkPolicy?: SandboxNetworkPolicy;
  resources?: { vcpus: number };
  signal?: AbortSignal | undefined;
}

export async function stopSession(
  session: { stop: () => Promise<unknown> } | null | undefined,
): Promise<void> {
  if (!session) return;
  try {
    await session.stop();
  } catch {}
}
