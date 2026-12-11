/**
 * Outbound network access for one Sandbox.
 *
 * `allow-all` opens the network with no Junior egress rules. The object form
 * also allows every domain, and adds Junior egress rules for the listed
 * domains. A domain is in at most one list. Each sandbox provider turns this
 * policy into its own network rules.
 */
export type SandboxNetworkPolicy =
  | "allow-all"
  | {
      /** Send requests for these domains through Junior's credentialed egress. */
      credentialEgress?: { credentialToken: string; domains: string[] };
      /** Add these headers to requests for these domains. */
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

/** Bind one tool call's cancellation to every sandbox filesystem operation. */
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

/** One file that streams into the Sandbox. */
export interface SandboxFileStream {
  /** Exact length of `content`. Any other length fails the write. */
  bytes: number;
  content: ReadableStream<Uint8Array>;
  mode?: number;
  path: string;
}

export interface SandboxWorkspace {
  /**
   * Return a public HTTPS URL for a server that listens on `port` in the
   * Sandbox. The URL stops working when the Sandbox stops, and works again
   * when the Sandbox resumes. A sandbox provider that cannot route public
   * traffic leaves it unset on its sessions.
   */
  createPreview?(port: number): Promise<string>;
  /** Return the URLs of the Previews that this Sandbox already serves. */
  previewUrls?(): string[];
  /** Return the id of the Sandbox that runs this workspace's commands now. */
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
  /**
   * Stream one file into the Sandbox, so the host holds no whole file. The
   * file at `path` changes only when the whole stream lands.
   */
  writeFileStream(file: SandboxFileStream): Promise<void>;
}

export interface SandboxSession extends SandboxWorkspace {
  readonly sandboxId: string;
  readonly sessionId: string;
  /** True when a later session of this Sandbox, with a new `sessionId`, starts with this session's files. */
  readonly keepsFilesAcrossSessions: boolean;
  /** When this session started, in epoch milliseconds. */
  readonly startedAtMs: number;
  readonly fs: SandboxFileSystem;
  /** Move the stop deadline to at least `untilMs`. A later deadline stays. */
  keepRunningUntil(untilMs: number): Promise<void>;
  mkDir(path: string): Promise<void>;
  // Sandbox acquisition passes its signal to these calls.
  readFileToBuffer(
    input: { cwd?: string; path: string },
    options?: { signal?: AbortSignal | undefined },
  ): Promise<Buffer | null | undefined>;
  snapshot(options?: {
    signal?: AbortSignal | undefined;
  }): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
  update(
    params: { networkPolicy?: SandboxNetworkPolicy },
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
  /** Stream one file to `path` in one request. A failure can leave a part. */
  writeFileStream(
    file: SandboxFileStream,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
}

/** Options shared by every provider call that returns a `SandboxSession`. */
export interface SandboxSessionOptions {
  /** Called when a session operation finds that the VM session is gone. */
  onUnavailable?: (sessionId: string) => void;
  /** Abort every provider request made through the returned session. */
  scopeSignal?: AbortSignal | undefined;
}

/** Input for one new Sandbox. */
export interface CreateSandboxSessionInput extends SandboxSessionOptions {
  name?: string;
  persistent?: boolean;
  /** Runtime image for a new Sandbox. Unused when `snapshotId` is set. */
  runtime?: string;
  /** Boot from this snapshot instead of an empty runtime image. */
  snapshotId?: string;
  timeoutMs: number;
  networkPolicy?: SandboxNetworkPolicy;
  resources?: { vcpus: number };
  /** Abort only the create request. */
  signal?: AbortSignal | undefined;
}

/** Best-effort stop; ignore secondary stop failures during cleanup. */
export async function stopSession(
  session: { stop: () => Promise<unknown> } | null | undefined,
): Promise<void> {
  if (!session) return;
  try {
    await session.stop();
  } catch {
    // Best-effort stop during cleanup.
  }
}
