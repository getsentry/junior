import type { AppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestAppContext,
  type TestAppContextInput,
  useAppContext,
} from "../../fixtures/app-context";
import { createInProcessQueue } from "../../fixtures/in-process-queue";
import { useDatabase } from "../../fixtures/sql";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";
import { SANDBOX_WORKSPACE_ROOT, sandboxSkillDir } from "@/chat/sandbox/paths";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import type { SkillMetadata } from "@/chat/skills";

type StructuredSandboxResult = {
  details: Record<string, unknown>;
};

import { createSandbox } from "@/chat/sandbox/sandbox";
import {
  parseSandboxEgressCredentialToken,
  setSandboxEgressAuthRequiredSignal,
  setSandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/session";
import { SANDBOX_EGRESS_PROXY_PATH } from "@/chat/sandbox/egress/proxy-path";
import { createSandboxRuntime } from "@/chat/sandbox/session";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { createWorkspace } from "@/workspaces/store";
import type { Workspace } from "@/workspaces/types";
import { juniorSnapshots } from "@/db/schema";
import { isRetryableSandboxFailure } from "@/chat/sandbox/provider";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { setCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { SandboxCallTimeoutError } from "@/chat/sandbox/errors";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { SandboxRef } from "@/chat/sandbox/ref";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { ConfigInput } from "@/config";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";

const SANDBOX_PLUGIN_CONFIG: PluginCatalogConfig = {
  inlineManifests: [
    {
      manifest: {
        name: "sentry",
        displayName: "Sentry",
        description: "Sentry",
        configKeys: [],
        commandEnv: { SENTRY_READ_ONLY: "1" },
        credentials: {
          type: "oauth-bearer",
          domains: ["sentry.io"],
          authTokenEnv: "SENTRY_AUTH_TOKEN",
          authTokenPlaceholder: "host_managed_credential",
        },
      },
    },
  ],
};

const sandboxGetMock = vi.fn();
const sandboxCreateMock = vi.fn();

// A test app with the Sentry plugin, memory state, a fixed base URL, the
// given sandbox settings, and a fake Vercel Sandbox SDK.
function sandboxAppInput(
  sandbox: ConfigInput["sandbox"] = {},
): TestAppContextInput {
  return {
    options: {
      deployment: { configuredBaseUrl: "https://junior.example.com" },
      secrets: { juniorSecret: "test-secret" },
      state: { adapter: "memory" },
      sandbox,
    },
    pluginConfig: SANDBOX_PLUGIN_CONFIG,
    sandboxProvider: fakeVercelSandboxProvider({
      create: sandboxCreateMock,
      get: sandboxGetMock,
    }),
  };
}

/** The snapshot that fresh sandboxes boot from by default. */
const BASE_SNAPSHOT_ID = "snap_base";

// Store the base runtime snapshot, as an earlier build would have.
async function storeBaseSnapshot(
  app: AppContext,
  snapshotId = BASE_SNAPSHOT_ID,
): Promise<void> {
  const current = profile.create(app, SANDBOX_RUNTIME)!;
  await setCachedSnapshot(app, {
    profileHash: current.hash,
    snapshotId,
    runtime: SANDBOX_RUNTIME,
    createdAtMs: Date.now(),
    dependencyCount: current.dependencyCount,
    buildDurationMs: 1,
  });
}

// Store a Workspace recipe, as the Workspace tools would have.
async function storeWorkspace(
  app: AppContext,
  recipe: { name: string; setupScript?: string; vcpus?: number },
): Promise<Workspace> {
  return await createWorkspace(app, { ...recipe, repos: [] });
}

// Store a ready snapshot of a recipe, as its build would have. Returns the
// profile hash of the recipe.
async function storeWorkspaceSnapshot(
  app: AppContext,
  workspace: Workspace,
  snapshotId: string,
): Promise<string> {
  const profileHash = profile.hash(app, SANDBOX_RUNTIME, workspace)!;
  const now = new Date();
  await app.sql.db().insert(juniorSnapshots).values({
    id: randomUUID(),
    workspaceId: workspace.id,
    profileHash,
    status: "ready",
    snapshotId,
    buildDurationMs: 1,
    generatedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return profileHash;
}

// Build a context for one test with the given sandbox settings.
async function useSandboxConfig(
  sandbox: ConfigInput["sandbox"] = {},
): Promise<AppContext> {
  const app = createTestAppContext(sandboxAppInput(sandbox));
  await storeBaseSnapshot(app);
  return app;
}
interface SandboxFixtureOptions {
  sandboxId?: string;
  /** The stored ref of an earlier Run. Wins over `sandboxId`. */
  sandboxRef?: SandboxRef;
  rotateOldSession?: boolean;
  onSandboxRefChanged?: (ref: SandboxRef) => void;
  sandboxDependencyProfileHash?: string;
  timeoutMs?: number;
  traceContext?: Record<string, unknown>;
  tracePropagation?: any;
  credentialEgress?: any;
  agentHooks?: {
    beforeToolExecute: ReturnType<typeof vi.fn>;
    prepareSandbox(workspace: SandboxWorkspace): Promise<void>;
  };
  onSandboxPrepare?: (sandbox: SandboxSession) => void | Promise<void>;
  onSandboxAcquired?: (sandbox: {
    sandboxId: string;
    sandboxDependencyProfileHash?: string;
  }) => void | Promise<void>;
  createNetworkPolicy?: (...args: any[]) => any;
  commandEnv?: () => Promise<Record<string, string>>;
}

function createTestSandboxRuntime(
  app: AppContext,
  options: SandboxFixtureOptions = {},
) {
  let skills: SkillMetadata[] = [];
  let referenceFiles: string[] = [];
  let runtime: ReturnType<typeof createSandboxRuntime> | undefined;
  const getRuntime = () =>
    (runtime ??= createSandboxRuntime(app, {
      sandboxRef: options.sandboxId
        ? {
            id: options.sandboxId,
            ...(options.sandboxDependencyProfileHash
              ? { profileHash: options.sandboxDependencyProfileHash }
              : undefined),
          }
        : undefined,
      skills,
      referenceFiles,
      timeoutMs: options.timeoutMs,
      traceContext: options.traceContext,
      commandEnv: options.commandEnv,
      createNetworkPolicy: options.createNetworkPolicy,
      onSandboxPrepare: options.onSandboxPrepare,
      onSandboxRefChanged: async (ref) => {
        await options.onSandboxAcquired?.({
          sandboxId: ref.id,
          ...(ref.profileHash
            ? { sandboxDependencyProfileHash: ref.profileHash }
            : undefined),
        });
      },
    }));
  return {
    configureSkills(nextSkills: SkillMetadata[]) {
      skills = [...nextSkills];
    },
    configureReferenceFiles(nextFiles: string[]) {
      referenceFiles = [...nextFiles];
    },
    getSandboxId: () => getRuntime().sandboxRef()?.id,
    getDependencyProfileHash: () => getRuntime().sandboxRef()?.profileHash,
    createSandbox: async (signal?: AbortSignal) =>
      await getRuntime().acquire(signal),
    ensureToolExecutors: async () => await getRuntime().tools(),
    refreshNetworkPolicy: async (
      ...args: Parameters<
        ReturnType<typeof createSandboxRuntime>["refreshNetworkPolicy"]
      >
    ) => await getRuntime().refreshNetworkPolicy(...args),
    close: () => getRuntime().close(),
  };
}

function createTestSandbox(
  app: AppContext,
  options: SandboxFixtureOptions = {},
) {
  let skills: SkillMetadata[] = [];
  let referenceFiles: string[] = [];
  let access: ReturnType<typeof createSandbox> | undefined;
  const getAccess = () =>
    (access ??= createSandbox(app, {
      rotateOldSession: options.rotateOldSession,
      sandboxRef: options.sandboxRef
        ? options.sandboxRef
        : options.sandboxId
          ? {
              id: options.sandboxId,
              ...(options.sandboxDependencyProfileHash
                ? { profileHash: options.sandboxDependencyProfileHash }
                : undefined),
            }
          : undefined,
      skills,
      referenceFiles,
      timeoutMs: options.timeoutMs,
      traceContext: options.traceContext,
      tracePropagation: options.tracePropagation,
      credentialEgress: options.credentialEgress,
      prepare: options.agentHooks
        ? async (workspace) =>
            await options.agentHooks?.prepareSandbox(workspace)
        : undefined,
      onSandboxRefChanged: async (ref) => {
        options.onSandboxRefChanged?.(ref);
        await options.onSandboxAcquired?.({
          sandboxId: ref.id,
          ...(ref.profileHash
            ? { sandboxDependencyProfileHash: ref.profileHash }
            : undefined),
        });
      },
    }));
  return {
    configureSkills(nextSkills: SkillMetadata[]) {
      skills = [...nextSkills];
    },
    configureReferenceFiles(nextFiles: string[]) {
      referenceFiles = [...nextFiles];
    },
    getSandboxId: () => getAccess().sandboxRef()?.id,
    getDependencyProfileHash: () => getAccess().sandboxRef()?.profileHash,
    canExecute: (toolName: string) => getAccess().tools.supports(toolName),
    createSandbox: async () => {
      const sandbox = getAccess();
      await sandbox.workspace.writeFiles([]);
      return sandbox.workspace;
    },
    execute: async <T>(params: {
      toolName: string;
      input: unknown;
      signal?: AbortSignal;
    }): Promise<{ result: T }> => {
      return { result: (await getAccess().tools.execute(params)) as T };
    },
  };
}

interface MockSandbox {
  name: string;
  persistent: boolean;
  session: {
    sessionId: string;
    createdAt: Date;
    timeout: number;
    fs: MockSandbox["fs"];
    mkDir: MockSandbox["mkDir"];
    writeFiles: MockSandbox["writeFiles"];
    readFileToBuffer: MockSandbox["readFileToBuffer"];
    runCommand: MockSandbox["runCommand"];
    stop: MockSandbox["stop"];
    extendTimeout: MockSandbox["extendTimeout"];
    snapshot: MockSandbox["snapshot"];
    update: MockSandbox["update"];
  };
  currentSession: ReturnType<typeof vi.fn>;
  fs: {
    readFile: ReturnType<typeof vi.fn>;
    writeFile: ReturnType<typeof vi.fn>;
    readdir: ReturnType<typeof vi.fn>;
    stat: ReturnType<typeof vi.fn>;
  };
  mkDir: ReturnType<typeof vi.fn>;
  writeFiles: ReturnType<typeof vi.fn>;
  readFileToBuffer: ReturnType<typeof vi.fn>;
  runCommand: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  extendTimeout: ReturnType<typeof vi.fn>;
  snapshot: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  /** Docker preparation of the guest. */
  ensureDocker: ReturnType<typeof vi.fn>;
}

/**
 * The provider waits for the guest's boot CA refresh and creates the
 * workspace root before it returns a session. The fake guest has no
 * refresh, so that command finishes at once and is not recorded. Docker
 * preparation goes to `ensureDocker`, so tests see only the commands that
 * they run.
 */
function guestRunCommand(
  runCommand: (input: { args?: string[] }) => Promise<unknown>,
  ensureDocker: (input: { signal?: AbortSignal }) => Promise<unknown>,
): MockSandbox["runCommand"] {
  return vi.fn(async (input: { args?: string[]; signal?: AbortSignal }) => {
    if (input.args?.some((arg) => arg.includes("[u]pdate-ca-"))) {
      return { exitCode: 0, stdout: async () => "", stderr: async () => "" };
    }
    if (input.args?.some((arg) => arg.includes("junior-ensure-docker"))) {
      await ensureDocker(input);
      return { exitCode: 0, stdout: async () => "", stderr: async () => "" };
    }
    return runCommand(input);
  });
}

function makeSandbox(
  name: string,
  options: {
    persistent?: boolean;
    timeoutMs?: number;
    writeFilesError?: unknown;
  } = {},
): MockSandbox {
  const fs = {
    readFile: vi.fn(async () => ""),
    writeFile: vi.fn(async () => {}),
    readdir: vi.fn(async () => []),
    stat: vi.fn(async () => ({ isDirectory: () => false })),
  };
  const mkDir = vi.fn(async () => {});
  const writeFiles = vi.fn(async () => {
    if (options.writeFilesError) {
      throw options.writeFilesError;
    }
  });
  const readFileToBuffer = vi.fn(async () => Buffer.from(""));
  const runCommand = vi.fn(async () => ({
    exitCode: 0,
    stdout: async () => "",
    stderr: async () => "",
  }));
  const stop = vi.fn(async () => {});
  // Like Vercel, an extension adds to the deadline.
  const extendTimeout = vi.fn(async (duration: number) => {
    session.timeout += duration;
  });
  const snapshot = vi.fn(async () => ({ snapshotId: "snap_test" }));
  const update = vi.fn(async () => {});
  const ensureDocker = vi.fn(async () => {});
  const session = {
    sessionId: `${name}_session`,
    createdAt: new Date(),
    timeout: options.timeoutMs ?? 30 * 60_000,
    fs,
    mkDir,
    writeFiles,
    readFileToBuffer,
    runCommand: guestRunCommand(runCommand, ensureDocker),
    stop,
    extendTimeout,
    snapshot,
    update,
  };

  return {
    name,
    persistent: options.persistent ?? false,
    session,
    currentSession: vi.fn(() => session),
    fs,
    mkDir,
    writeFiles,
    readFileToBuffer,
    runCommand,
    stop,
    extendTimeout,
    snapshot,
    update,
    ensureDocker,
  };
}

function sentryForwardURLFromPolicy(policy: unknown): string | undefined {
  const allow = (
    policy as { allow?: Record<string, Array<{ forwardURL?: string }>> }
  ).allow;
  return allow?.["sentry.io"]?.[0]?.forwardURL;
}

function credentialTokenFromForwardURL(
  forwardURL: string | undefined,
): string | undefined {
  if (!forwardURL) {
    return undefined;
  }
  const pathname = new URL(forwardURL).pathname;
  const prefix = `${SANDBOX_EGRESS_PROXY_PATH}/`;
  return pathname.startsWith(prefix)
    ? pathname.slice(prefix.length)
    : undefined;
}

function mockAbortableSandboxCreate(name: string) {
  let releaseFetch: () => void = () => {};
  let requestSignal: AbortSignal | undefined;
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) =>
      await new Promise<Response>((resolve, reject) => {
        requestSignal = init?.signal ?? undefined;
        releaseFetch = () => resolve(new Response());
        const onAbort = () => reject(requestSignal?.reason);
        if (requestSignal?.aborted) {
          onAbort();
          return;
        }
        requestSignal?.addEventListener("abort", onAbort, { once: true });
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  sandboxCreateMock.mockImplementationOnce(
    async (params: { fetch?: typeof globalThis.fetch }) => {
      await params.fetch!("https://api.vercel.test/sandboxes");
      return makeSandbox(name);
    },
  );
  return {
    fetchMock,
    release: () => releaseFetch(),
    signal: () => requestSignal,
  };
}

function createApiError(
  status: number,
  statusText: string,
  code: string,
  message: string,
): Error {
  return Object.assign(new Error(`Status code ${status} is not ok`), {
    response: {
      status,
      statusText,
      url: "https://vercel.com/api/v1/sandboxes/sbx_test/fs/mkdir",
      headers: {
        get: (_name: string) => null,
      },
    },
    json: {
      error: {
        code,
        message,
      },
    },
    sandboxId: "sbx_test",
  });
}

function createStreamInterruptedError(): Error {
  return Object.assign(new Error("Stream ended before command finished"), {
    name: "StreamError",
  });
}

function createClosedStreamError(): Error {
  return Object.assign(
    new Error("Sandbox stream was closed and is not accepting commands."),
    { name: "StreamError" },
  );
}

async function expectWorkspaceToDelegate(
  workspace: SandboxSession | SandboxWorkspace,
  sandbox: MockSandbox,
): Promise<void> {
  const fileBuffer = Buffer.from("workspace file");
  const commandResult = {
    exitCode: 0,
    stdout: async () => "stdout",
    stderr: async () => "stderr",
  };

  sandbox.readFileToBuffer.mockResolvedValueOnce(fileBuffer);
  await expect(
    workspace.readFileToBuffer({ path: "/tmp/workspace.txt" }),
  ).resolves.toBe(fileBuffer);
  expect(sandbox.readFileToBuffer).toHaveBeenCalledWith(
    { path: "/tmp/workspace.txt" },
    undefined,
  );

  sandbox.runCommand.mockResolvedValueOnce(commandResult);
  const delegatedResult = await workspace.runCommand({
    cmd: "pwd",
    args: ["-P"],
    cwd: "/tmp",
  });
  expect(delegatedResult.exitCode).toBe(commandResult.exitCode);
  expect(delegatedResult.stdout).toBe("stdout");
  expect(delegatedResult.stderr).toBe("stderr");
  expect(sandbox.runCommand).toHaveBeenCalledWith({
    cmd: "pwd",
    args: ["-P"],
    cwd: "/tmp",
  });
}

useDatabase();

const records = useLogRecords();
const sentry = useSentryCapture();

describe("createTestSandbox", () => {
  beforeEach(() => {
    sandboxGetMock.mockReset();
    sandboxCreateMock.mockReset();
    delete process.env["VERCEL_TOKEN"];
    delete process.env["VERCEL_TEAM_ID"];
    delete process.env["VERCEL_PROJECT_ID"];
    delete process.env["VERCEL_OIDC_TOKEN"];
    delete process.env["VERCEL_SANDBOX_KEEPALIVE_MS"];
    delete process.env["SANDBOX_VCPUS"];
  });
  // After the hook above clears the env that a test may have set.
  const testApp = useAppContext(() => sandboxAppInput());
  beforeEach(async () => {
    await storeBaseSnapshot(testApp());
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await testApp().state.close();
  });

  it("preserves an unopened sandbox reference without rewriting its profile", () => {
    const sandbox = createSandbox(testApp(), {
      sandboxRef: { id: "sbx_existing", profileHash: "persisted-profile" },
      skills: [],
      referenceFiles: [],
    });

    expect(sandbox.sandboxRef()).toEqual({
      id: "sbx_existing",
      profileHash: "persisted-profile",
    });
    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("pins workspace commands to the acquired session without SDK replay", async () => {
    const sandbox = makeSandbox("sbx_pinned_session");
    const resumingRunCommand = vi.fn();
    sandboxGetMock.mockResolvedValueOnce({
      ...sandbox,
      runCommand: resumingRunCommand,
    });
    const workspace = await testApp().sandboxProvider.getSession({
      name: "sbx_pinned_session",
    });

    await workspace.runCommand({ cmd: "gh", args: ["pr", "create"] });

    expect(sandbox.session.runCommand).toHaveBeenCalledWith({
      cmd: "gh",
      args: ["pr", "create"],
    });
    expect(resumingRunCommand).not.toHaveBeenCalled();
  });

  it("creates a preview URL and keeps the ports that are already exposed", async () => {
    const sandbox = makeSandbox("sbx_preview");
    const routes = [{ port: 4000, subdomain: "sbx-preview-4000" }];
    const update = vi.fn(async ({ ports }: { ports: number[] }) => {
      routes.splice(
        0,
        routes.length,
        ...ports.map((port) => ({ port, subdomain: `sbx-preview-${port}` })),
      );
    });
    sandboxCreateMock.mockResolvedValueOnce({
      ...sandbox,
      update,
      currentSession: () => ({
        ...sandbox.session,
        routes,
        domain: (port: number) =>
          `https://${routes.find((route) => route.port === port)!.subdomain}.vercel.run`,
      }),
    });
    const workspace = await createTestSandbox(testApp()).createSandbox();

    await expect(workspace.createPreview!(3000)).resolves.toBe(
      "https://sbx-preview-3000.vercel.run",
    );
    await expect(workspace.createPreview!(3000)).resolves.toBe(
      "https://sbx-preview-3000.vercel.run",
    );

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ ports: [4000, 3000] });
  });

  it("fails a stopped hinted session and reacquires it on a later call", async () => {
    const stoppedSandbox = makeSandbox("sbx_stopped", {
      writeFilesError: createApiError(
        410,
        "Gone",
        "sandbox_stopped",
        "Sandbox has stopped execution and is no longer available",
      ),
    });
    const recoveredSandbox = makeSandbox("sbx_stopped");

    sandboxGetMock
      .mockResolvedValueOnce(stoppedSandbox)
      .mockResolvedValueOnce(recoveredSandbox);

    const executor = createTestSandbox(testApp(), { sandboxId: "sbx_stopped" });
    executor.configureSkills([]);

    await expect(executor.createSandbox()).rejects.toBeInstanceOf(
      ToolInputError,
    );
    const sandbox = await executor.createSandbox();

    await expectWorkspaceToDelegate(sandbox, recoveredSandbox);
    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_stopped",
      resume: true,
      fetch: expect.any(Function),
    });
    expect(sandboxGetMock).toHaveBeenCalledTimes(2);
    expect(sandboxCreateMock).not.toHaveBeenCalled();
    expect(stoppedSandbox.writeFiles).toHaveBeenCalled();
    expect(recoveredSandbox.writeFiles).toHaveBeenCalled();
    expect(executor.getSandboxId()).toBe("sbx_stopped");
  });

  it("reports a fresh sandbox reference before session preparation can fail", async () => {
    const unavailable = createClosedStreamError();
    const freshSandbox = makeSandbox("sbx_prepare_failure");
    const callOrder: string[] = [];
    sandboxCreateMock.mockResolvedValue(freshSandbox);

    const executor = createTestSandbox(testApp(), {
      onSandboxAcquired: async () => {
        callOrder.push("reference");
      },
      agentHooks: {
        beforeToolExecute: vi.fn(),
        prepareSandbox: vi.fn(async () => {
          callOrder.push("prepare");
          throw unavailable;
        }),
      },
    });
    executor.configureSkills([]);

    await expect(executor.createSandbox()).rejects.toBeInstanceOf(
      ToolInputError,
    );

    expect(callOrder).toEqual(["reference", "prepare"]);
    expect(executor.getSandboxId()).toBe("sbx_prepare_failure");
    expect(freshSandbox.stop).not.toHaveBeenCalled();
  });

  it("retries durable reference reporting after persistence fails", async () => {
    const freshSandbox = makeSandbox("sbx_ref_retry");
    const replacementSandbox = makeSandbox("sbx_ref_retry_replacement");
    const persistenceError = new Error("state unavailable");
    const onSandboxAcquired = vi
      .fn()
      .mockRejectedValueOnce(persistenceError)
      .mockResolvedValueOnce(undefined);
    sandboxCreateMock
      .mockResolvedValueOnce(freshSandbox)
      .mockResolvedValueOnce(replacementSandbox);

    const executor = createTestSandbox(testApp(), { onSandboxAcquired });
    executor.configureSkills([]);

    await expect(executor.createSandbox()).rejects.toBe(persistenceError);
    await expect(executor.createSandbox()).resolves.toBeDefined();

    expect(onSandboxAcquired).toHaveBeenCalledTimes(2);
    expect(sandboxCreateMock).toHaveBeenCalledTimes(2);
    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(freshSandbox.stop).toHaveBeenCalledTimes(1);
  });

  it("shares in-flight sandbox setup across parallel executor initialization", async () => {
    const freshSandbox = makeSandbox("sbx_parallel_boot");
    sandboxCreateMock.mockResolvedValue(freshSandbox);

    let markPrepareStarted: () => void = () => {};
    let releasePrepare: () => void = () => {};
    const prepareStarted = new Promise<void>((resolve) => {
      markPrepareStarted = resolve;
    });
    const prepareReleased = new Promise<void>((resolve) => {
      releasePrepare = resolve;
    });
    const onSandboxPrepare = vi.fn(async () => {
      markPrepareStarted();
      await prepareReleased;
    });
    const manager = createTestSandboxRuntime(testApp(), {
      onSandboxPrepare,
    });
    manager.configureSkills([]);

    const first = manager.ensureToolExecutors();
    await prepareStarted;
    const second = manager.ensureToolExecutors();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(onSandboxPrepare).toHaveBeenCalledTimes(1);

    releasePrepare();
    const [firstExecutors, secondExecutors] = await Promise.all([
      first,
      second,
    ]);

    expect(firstExecutors.fs).toBe(secondExecutors.fs);
    expect(freshSandbox.mkDir).not.toHaveBeenCalled();
  });

  it("cancels sandbox acquisition with the tool signal", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    sandboxCreateMock.mockImplementationOnce(
      async (params: { fetch?: typeof globalThis.fetch }) =>
        await params.fetch!("https://api.vercel.test/sandboxes", {
          signal: new AbortController().signal,
        }),
    );
    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);
    const controller = new AbortController();
    const deadline = new Error("turn deadline");

    const pending = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledOnce());
    controller.abort(deadline);

    await expect(pending).rejects.toBe(deadline);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.vercel.test/sandboxes",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("sends sandbox API requests through the process fetch without a tool signal", async () => {
    const fetchMock = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", fetchMock);
    sandboxCreateMock.mockImplementationOnce(
      async (params: { fetch?: typeof globalThis.fetch }) => {
        await params.fetch!("https://api.vercel.test/sandboxes");
        return makeSandbox("sbx_process_fetch");
      },
    );
    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await executor.execute({ toolName: "bash", input: { command: "pwd" } });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.vercel.test/sandboxes",
      undefined,
    );
  });

  it("keeps a shared acquisition alive when its first caller is cancelled", async () => {
    const acquisition = mockAbortableSandboxCreate("sbx_shared_after_abort");
    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);
    const firstController = new AbortController();
    const secondController = new AbortController();
    const firstReason = new Error("first turn ended");

    const first = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: firstController.signal,
    });
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledOnce());
    const second = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: secondController.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    firstController.abort(firstReason);

    await expect(first).rejects.toBe(firstReason);
    expect(acquisition.signal()?.aborted).toBe(false);
    acquisition.release();
    await expect(second).resolves.toBeDefined();
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
  });

  it("lets a later caller cancel without aborting the shared acquisition", async () => {
    const acquisition = mockAbortableSandboxCreate("sbx_shared_later_abort");
    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);
    const firstController = new AbortController();
    const secondController = new AbortController();
    const secondReason = new Error("second turn ended");

    const first = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: firstController.signal,
    });
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledOnce());
    const second = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: secondController.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    secondController.abort(secondReason);

    await expect(second).rejects.toBe(secondReason);
    expect(acquisition.signal()?.aborted).toBe(false);
    acquisition.release();
    await expect(first).resolves.toBeDefined();
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
  });

  it("retries an acquisition abandoned by all earlier callers", async () => {
    mockAbortableSandboxCreate("sbx_abandoned");
    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);
    const controller = new AbortController();
    const reason = new Error("caller stopped waiting");

    const abandoned = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledOnce());

    controller.abort(reason);
    await expect(abandoned).rejects.toBe(reason);

    sandboxCreateMock.mockResolvedValueOnce(makeSandbox("sbx_recovered"));
    const recovered = executor.execute({
      toolName: "bash",
      input: { command: "pwd" },
      signal: new AbortController().signal,
    });

    await expect(recovered).resolves.toBeDefined();
    expect(sandboxCreateMock).toHaveBeenCalledTimes(2);
  });

  // Each step waits for the abort of the signal it got, then finishes as if
  // it ignored the abort.
  const ACQUISITION_STEPS = {
    "network policy": (sandbox: MockSandbox) => sandbox.update,
    "skill sync": (sandbox: MockSandbox) => sandbox.writeFiles,
    "Docker ensure": (sandbox: MockSandbox) => sandbox.ensureDocker,
  };
  const STEP_NAMES = Object.keys(ACQUISITION_STEPS) as Array<
    keyof typeof ACQUISITION_STEPS
  >;
  const signalOf = (args: unknown[]) =>
    (args.at(-1) as { signal?: AbortSignal } | undefined)?.signal;
  const finishAfterAbort = async (...args: unknown[]): Promise<void> => {
    const signal = signalOf(args);
    // A step without a signal never sees the abort.
    if (!signal) return await new Promise<never>(() => {});
    if (signal.aborted) return;
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
  };
  const policyOptions = {
    createNetworkPolicy: () => ({
      credentialEgress: { credentialToken: "token", domains: ["api.example"] },
    }),
  };

  it.each(STEP_NAMES)(
    "stops creating a sandbox when its caller aborts during %s",
    async (stepName) => {
      const sandbox = makeSandbox("sbx_create_abort");
      const step = ACQUISITION_STEPS[stepName](sandbox);
      step.mockImplementationOnce(finishAfterAbort);
      sandboxCreateMock.mockResolvedValueOnce(sandbox);
      const onSandboxPrepare = vi.fn();
      const manager = createTestSandboxRuntime(testApp(), {
        ...policyOptions,
        onSandboxPrepare,
      });
      manager.configureSkills([]);
      const controller = new AbortController();
      const reason = new Error("loader timed out");

      const acquired = manager.createSandbox(controller.signal);
      await vi.waitFor(() => expect(step).toHaveBeenCalledOnce());
      controller.abort(reason);

      await expect(acquired).rejects.toBe(reason);
      expect(signalOf(step.mock.calls[0]!)?.aborted).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const later = STEP_NAMES.slice(STEP_NAMES.indexOf(stepName) + 1);
      for (const name of later) {
        expect(ACQUISITION_STEPS[name](sandbox)).not.toHaveBeenCalled();
      }
      expect(onSandboxPrepare).not.toHaveBeenCalled();
    },
  );

  it("stops restoring a sandbox when its caller aborts during preparation", async () => {
    const sandbox = makeSandbox("sbx_restore_abort");
    const steps = STEP_NAMES.map((name) => ACQUISITION_STEPS[name](sandbox));
    for (const step of steps) step.mockImplementationOnce(finishAfterAbort);
    sandboxGetMock.mockResolvedValue(sandbox);
    const onSandboxPrepare = vi.fn();
    const manager = createTestSandboxRuntime(testApp(), {
      ...policyOptions,
      sandboxId: "sbx_restore_abort",
      onSandboxPrepare,
    });
    manager.configureSkills([]);
    const controller = new AbortController();
    const reason = new Error("loader timed out");

    const acquired = manager.createSandbox(controller.signal);
    await vi.waitFor(() => {
      for (const step of steps) expect(step).toHaveBeenCalledOnce();
    });
    controller.abort(reason);

    await expect(acquired).rejects.toBe(reason);
    for (const step of steps) {
      expect(signalOf(step.mock.calls[0]!)?.aborted).toBe(true);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onSandboxPrepare).not.toHaveBeenCalled();
  });

  it("records which path sandbox acquisition took", async () => {
    sandboxCreateMock.mockResolvedValueOnce(makeSandbox("sbx_created"));
    const fresh = createTestSandboxRuntime(testApp());
    await fresh.createSandbox();
    await fresh.createSandbox();

    sandboxGetMock.mockResolvedValueOnce(makeSandbox("sbx_resumed"));
    await createTestSandboxRuntime(testApp(), {
      sandboxId: "sbx_resumed",
    }).createSandbox();

    expect(
      sentry.spans
        .filter((span) => span.name === "sandbox.acquire")
        .map((span) => span.attributes?.["app.sandbox.acquire.outcome"]),
    ).toEqual(["created", "memory", "resumed"]);
  });

  it("does not report a reference change when restoring the same sandbox", async () => {
    const restoredSandbox = makeSandbox("sbx_restored");
    const onSandboxAcquired = vi.fn();
    sandboxGetMock.mockResolvedValue(restoredSandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_restored",
      onSandboxAcquired,
    });
    executor.configureSkills([]);

    await executor.createSandbox();

    expect(onSandboxAcquired).not.toHaveBeenCalled();
  });

  it("keeps restored sandbox policy tracking tied to the applied policy", async () => {
    const restoredSandbox = makeSandbox("sbx_restored_policy");
    const firstPolicy = {
      credentialEgress: {
        credentialToken: "first-token",
        domains: ["api.first.example"],
      },
    };
    const secondPolicy = {
      credentialEgress: {
        credentialToken: "second-token",
        domains: ["api.second.example"],
      },
    };
    const createNetworkPolicy = vi
      .fn()
      .mockReturnValueOnce(firstPolicy)
      .mockReturnValueOnce(secondPolicy);
    sandboxGetMock.mockResolvedValue(restoredSandbox);

    const manager = createTestSandboxRuntime(testApp(), {
      sandboxId: "sbx_restored_policy",
      createNetworkPolicy,
    });
    manager.configureSkills([]);

    await manager.createSandbox();
    await manager.refreshNetworkPolicy();

    expect(restoredSandbox.update).toHaveBeenNthCalledWith(
      1,
      {
        networkPolicy: {
          allow: {
            "*": [],
            "api.first.example": [
              {
                forwardURL:
                  "https://junior.example.com/api/internal/sandbox-egress/first-token",
              },
            ],
          },
        },
      },
      expect.anything(),
    );
    expect(restoredSandbox.update).toHaveBeenNthCalledWith(
      2,
      {
        networkPolicy: {
          allow: {
            "*": [],
            "api.second.example": [
              {
                forwardURL:
                  "https://junior.example.com/api/internal/sandbox-egress/second-token",
              },
            ],
          },
        },
      },
      expect.anything(),
    );
    expect(createNetworkPolicy).toHaveBeenCalledTimes(2);
  });

  it("prepares a restored sandbox while its network policy applies", async () => {
    const restoredSandbox = makeSandbox("sbx_restored_overlap");
    const events: string[] = [];
    let releasePolicy: () => void = () => {};
    restoredSandbox.update.mockImplementationOnce(async () => {
      events.push("policy:start");
      await new Promise<void>((resolve) => {
        releasePolicy = resolve;
      });
      events.push("policy:end");
    });
    restoredSandbox.writeFiles.mockImplementation(async () => {
      events.push("skills");
    });
    restoredSandbox.ensureDocker.mockImplementationOnce(async () => {
      events.push("docker");
    });
    const onSandboxPrepare = vi.fn(async () => {
      events.push("plugins");
    });
    sandboxGetMock.mockResolvedValue(restoredSandbox);

    const manager = createTestSandboxRuntime(testApp(), {
      sandboxId: "sbx_restored_overlap",
      createNetworkPolicy: () => ({
        credentialEgress: {
          credentialToken: "token",
          domains: ["api.example"],
        },
      }),
      onSandboxPrepare,
    });
    manager.configureSkills([]);

    const acquired = manager.createSandbox();
    await vi.waitFor(() =>
      expect(events).toEqual(
        expect.arrayContaining(["policy:start", "skills", "docker"]),
      ),
    );
    expect(onSandboxPrepare).not.toHaveBeenCalled();

    releasePolicy();
    await acquired;

    expect(events.slice(-2)).toEqual(["policy:end", "plugins"]);
  });

  it("fails a restored sandbox only after every preparation step settles", async () => {
    const unavailable = createApiError(
      410,
      "Gone",
      "sandbox_stopped",
      "Sandbox has stopped execution and is no longer available",
    );
    const restoredSandbox = makeSandbox("sbx_restored_failure", {
      writeFilesError: unavailable,
    });
    restoredSandbox.update.mockRejectedValueOnce(
      createApiError(
        500,
        "Internal Server Error",
        "sandbox_api_error",
        "Sandbox API failed",
      ),
    );
    let dockerStarted = false;
    let releaseDocker: () => void = () => {};
    restoredSandbox.ensureDocker.mockImplementationOnce(async () => {
      dockerStarted = true;
      await new Promise<void>((resolve) => {
        releaseDocker = resolve;
      });
    });
    const onSandboxPrepare = vi.fn();
    sandboxGetMock.mockResolvedValue(restoredSandbox);

    const manager = createTestSandboxRuntime(testApp(), {
      sandboxId: "sbx_restored_failure",
      createNetworkPolicy: () => ({
        credentialEgress: {
          credentialToken: "token",
          domains: ["api.example"],
        },
      }),
      onSandboxPrepare,
    });
    manager.configureSkills([]);

    let settled = false;
    const acquired = manager.createSandbox().finally(() => {
      settled = true;
    });
    await vi.waitFor(() => {
      expect(dockerStarted).toBe(true);
      expect(restoredSandbox.update).toHaveBeenCalled();
      expect(restoredSandbox.writeFiles).toHaveBeenCalled();
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    releaseDocker();
    const error = await acquired.catch((caught: unknown) => caught);

    expect(testApp().sandboxProvider.errors.isUnavailable(error)).toBe(true);
    expect(onSandboxPrepare).not.toHaveBeenCalled();
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("keeps network policy tied to the acquired session", async () => {
    const sandbox = makeSandbox("sbx_cached_policy");
    sandboxCreateMock.mockResolvedValue(sandbox);
    let providerDomain = "api.first.example";
    const createNetworkPolicy = vi.fn((sandboxId: string) => ({
      credentialEgress: {
        credentialToken: sandboxId,
        domains: [providerDomain],
      },
    }));

    const manager = createTestSandboxRuntime(testApp(), {
      createNetworkPolicy,
    });
    manager.configureSkills([]);

    await manager.createSandbox();
    await manager.createSandbox();
    expect(sandbox.update).toHaveBeenCalledTimes(1);
    expect(sandbox.update).toHaveBeenCalledWith(
      {
        networkPolicy: {
          allow: {
            "*": [],
            "api.first.example": [
              {
                forwardURL:
                  "https://junior.example.com/api/internal/sandbox-egress/sbx_cached_policy_session",
              },
            ],
          },
        },
      },
      expect.anything(),
    );

    sandbox.currentSession.mockReturnValue({
      sessionId: "sbx_cached_policy_resumed_session",
    });
    await manager.createSandbox();

    expect(sandbox.update).toHaveBeenCalledTimes(1);

    providerDomain = "api.second.example";
    await manager.refreshNetworkPolicy();

    expect(sandbox.update).toHaveBeenCalledTimes(2);
    expect(sandbox.update).toHaveBeenLastCalledWith(
      {
        networkPolicy: {
          allow: {
            "*": [],
            "api.second.example": [
              {
                forwardURL:
                  "https://junior.example.com/api/internal/sandbox-egress/sbx_cached_policy_session",
              },
            ],
          },
        },
      },
      expect.anything(),
    );
  });

  it("passes token-based Vercel Sandbox credentials to the sandbox SDK", async () => {
    const app = await useSandboxConfig({
      vercel: {
        token: "sandbox-token",
        teamId: "team_123",
        projectId: "prj_123",
      },
    });

    const freshSandbox = makeSandbox("sbx_created");

    sandboxCreateMock.mockResolvedValue(freshSandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    await executor.createSandbox();

    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(sandboxCreateMock).toHaveBeenCalledWith({
      timeout: 1000 * 60 * 30,
      source: { type: "snapshot", snapshotId: BASE_SNAPSHOT_ID },
      token: "sandbox-token",
      teamId: "team_123",
      projectId: "prj_123",
      fetch: expect.any(Function),
    });
  });

  it("reopens the current sandbox when its stored profile no longer matches", async () => {
    const restoredSandbox = makeSandbox("sbx_old");
    sandboxGetMock.mockResolvedValueOnce(restoredSandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_old",
      sandboxDependencyProfileHash: "old-profile",
    });
    executor.configureSkills([]);

    const sandbox = await executor.createSandbox();

    await expectWorkspaceToDelegate(sandbox, restoredSandbox);
    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_old",
      resume: true,
      fetch: expect.any(Function),
    });
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("replaces a live workspace when the same recipe id has a new profile", async () => {
    const initialSandbox = makeSandbox("sbx_workspace_initial");
    const refreshedSandbox = makeSandbox("sbx_workspace_refreshed");
    sandboxCreateMock
      .mockResolvedValueOnce(initialSandbox)
      .mockResolvedValueOnce(refreshedSandbox);
    const workspace = await storeWorkspace(testApp(), { name: "sentry" });
    const refreshed = { ...workspace, setupScript: "echo refreshed" };
    await storeWorkspaceSnapshot(testApp(), workspace, "snap_initial");
    await storeWorkspaceSnapshot(testApp(), refreshed, "snap_refreshed");
    const runtime = createSandboxRuntime(testApp(), {
      workspace,
      skills: [],
      referenceFiles: [],
    });

    await runtime.acquire();
    await runtime.switchWorkspace(refreshed);

    expect(sandboxCreateMock).toHaveBeenCalledTimes(2);
    expect(initialSandbox.stop).toHaveBeenCalledTimes(1);
    expect(runtime.sandboxRef()?.id).toBe("sbx_workspace_refreshed");
  });

  it("keeps a workspace sandbox usable after the tool call that switched to it ends", async () => {
    let sandboxFetch: typeof globalThis.fetch | undefined;
    sandboxCreateMock
      .mockResolvedValueOnce(makeSandbox("sbx_workspace_initial"))
      .mockImplementationOnce(
        async (params: { fetch?: typeof globalThis.fetch }) => {
          sandboxFetch = params.fetch;
          return makeSandbox("sbx_workspace_next");
        },
      );
    const sentry = await storeWorkspace(testApp(), { name: "sentry" });
    const junior = await storeWorkspace(testApp(), { name: "junior" });
    await storeWorkspaceSnapshot(testApp(), sentry, "snap_sentry");
    await storeWorkspaceSnapshot(testApp(), junior, "snap_junior");
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const runtime = createSandboxRuntime(testApp(), {
      workspace: sentry,
      skills: [],
      referenceFiles: [],
    });
    await runtime.acquire();
    const toolCall = new AbortController();

    await runtime.switchWorkspace(junior, toolCall.signal);
    // The run ends, for example to wait for an authorization.
    toolCall.abort(new Error("run aborted"));

    await sandboxFetch!("https://api.vercel.test/sandboxes/sbx_workspace_next");
    expect(fetchMock.mock.calls.at(-1)?.[1]?.signal?.aborted).not.toBe(true);
  });

  it("keeps the live sandbox when workspace switch is cancelled mid-boot", async () => {
    const initialSandbox = makeSandbox("sbx_workspace_initial");
    const nextSandbox = makeSandbox("sbx_workspace_next");
    let releaseCreate: (() => void) | undefined;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    sandboxCreateMock
      .mockResolvedValueOnce(initialSandbox)
      .mockImplementationOnce(async () => {
        await createGate;
        return nextSandbox;
      });
    const initialWorkspace = await storeWorkspace(testApp(), {
      name: "initial",
    });
    const nextWorkspace = await storeWorkspace(testApp(), { name: "next" });
    await storeWorkspaceSnapshot(testApp(), initialWorkspace, "snap_initial");
    await storeWorkspaceSnapshot(testApp(), nextWorkspace, "snap_next");
    const runtime = createSandboxRuntime(testApp(), {
      workspace: initialWorkspace,
      skills: [],
      referenceFiles: [],
    });
    await runtime.acquire();
    const controller = new AbortController();
    const reason = new Error("switch cancelled mid-boot");

    const switchPromise = runtime.switchWorkspace(
      nextWorkspace,
      controller.signal,
    );
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledTimes(2));
    controller.abort(reason);
    releaseCreate?.();

    await expect(switchPromise).rejects.toBe(reason);
    expect(initialSandbox.stop).not.toHaveBeenCalled();
    expect(nextSandbox.stop).toHaveBeenCalledTimes(1);
    expect(runtime.sandboxRef()?.id).toBe("sbx_workspace_initial");
  });

  it("keeps a durable same-recipe sandbox when switch is repeated cold", async () => {
    const workspace = {
      id: "workspace-1",
      name: "sentry",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const profileHash = profile.hash(testApp(), SANDBOX_RUNTIME, workspace)!;
    const runtime = createSandboxRuntime(testApp(), {
      sandboxRef: {
        id: "sbx_workspace_same",
        profileHash,
        workspaceId: "workspace-1",
      },
      workspace,
      skills: [],
      referenceFiles: [],
    });

    await runtime.switchWorkspace(workspace);

    expect(sandboxCreateMock).not.toHaveBeenCalled();
    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(runtime.sandboxRef()).toEqual({
      id: "sbx_workspace_same",
      profileHash,
      workspaceId: "workspace-1",
    });
  });

  it("reopens the current sandbox when the Workspace row is missing", async () => {
    const restored = makeSandbox("sbx_missing_recipe");
    sandboxGetMock.mockResolvedValueOnce(restored);
    const refs: Array<{
      id: string;
      workspaceId?: string;
      profileHash?: string;
    } | null> = [];
    const runtime = createSandboxRuntime(testApp(), {
      sandboxRef: {
        id: "sbx_missing_recipe",
        profileHash: "profile-workspace",
        workspaceId: "workspace-deleted",
      },
      skills: [],
      referenceFiles: [],
      onSandboxRefChanged: (ref) => {
        refs.push(ref);
      },
    });

    await runtime.acquire();

    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_missing_recipe",
      resume: true,
      fetch: expect.any(Function),
    });
    expect(sandboxCreateMock).not.toHaveBeenCalled();
    expect(runtime.sandboxRef()).toEqual({
      id: "sbx_missing_recipe",
      profileHash: "profile-workspace",
      workspaceId: "workspace-deleted",
    });
    expect(refs).toEqual([]);
  });

  it("reopens the current sandbox when the Workspace profile changes", async () => {
    const restored = makeSandbox("sbx_recipe_changed");
    sandboxGetMock.mockResolvedValueOnce(restored);
    const runtime = createSandboxRuntime(testApp(), {
      sandboxRef: {
        id: "sbx_recipe_changed",
        profileHash: "profile-old",
        workspaceId: "workspace-1",
      },
      workspace: {
        id: "workspace-1",
        name: "sentry-docs",
        setupScript: "echo new",
        vcpus: null,
        snapshot: null,
        repos: [],
      },
      skills: [],
      referenceFiles: [],
    });

    await runtime.acquire();

    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_recipe_changed",
      resume: true,
      fetch: expect.any(Function),
    });
    expect(sandboxCreateMock).not.toHaveBeenCalled();
    expect(runtime.sandboxRef()).toEqual({
      id: "sbx_recipe_changed",
      profileHash: "profile-old",
      workspaceId: "workspace-1",
    });
  });

  it("prepares the active sandbox after loading a ready Workspace snapshot", async () => {
    const activeSandbox = makeSandbox("sbx_workspace_active");
    const onWorkspacePrepare = vi.fn(
      async (_sandbox: SandboxSession, _workspace: unknown) => {},
    );
    const workspace = await storeWorkspace(testApp(), { name: "sentry" });
    await storeWorkspaceSnapshot(testApp(), workspace, "snap_workspace");
    sandboxCreateMock.mockResolvedValueOnce(activeSandbox);
    const runtime = createSandboxRuntime(testApp(), {
      workspace,
      skills: [],
      referenceFiles: [],
      onWorkspacePrepare,
    });

    await runtime.acquire();

    expect(onWorkspacePrepare).toHaveBeenCalledOnce();
    expect(onWorkspacePrepare.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ sandboxId: "sbx_workspace_active" }),
    );
    expect(onWorkspacePrepare.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ id: workspace.id }),
    );
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: "snapshot", snapshotId: "snap_workspace" },
      }),
    );
  });

  it("loads a ready Workspace snapshot without starting a build", async () => {
    const app = await useSandboxConfig({ vcpus: 4 });
    const controller = new AbortController();
    sandboxCreateMock.mockResolvedValueOnce(makeSandbox("sbx_workspace_setup"));
    const workspace = await storeWorkspace(app, {
      name: "setup",
      setupScript: "echo ready",
      vcpus: 8,
    });
    await storeWorkspaceSnapshot(app, workspace, "snap_workspace_setup");
    const runtime = createSandboxRuntime(app, {
      workspace,
      skills: [],
      referenceFiles: [],
    });

    await runtime.acquire(controller.signal);

    // The Workspace size wins over the app setting.
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: "snapshot", snapshotId: "snap_workspace_setup" },
        resources: { vcpus: 8 },
      }),
    );
  });

  it("forwards abort signal into Workspace provider preparation", async () => {
    const controller = new AbortController();
    let providerSignal: AbortSignal | undefined;
    let markProviderStarted: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      markProviderStarted = resolve;
    });
    const workspace = await storeWorkspace(testApp(), { name: "provider" });
    await storeWorkspaceSnapshot(testApp(), workspace, "snap_provider");
    sandboxCreateMock.mockResolvedValueOnce(
      makeSandbox("sbx_workspace_provider_active"),
    );
    const runtime = createSandboxRuntime(testApp(), {
      workspace,
      skills: [],
      referenceFiles: [],
      onWorkspacePrepare: async (_sandbox, _workspace, signal) => {
        providerSignal = signal;
        markProviderStarted?.();
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        signal?.throwIfAborted();
      },
    });

    const acquirePromise = runtime.acquire(controller.signal);
    await providerStarted;
    expect(providerSignal).toBeInstanceOf(AbortSignal);
    expect(providerSignal?.aborted).toBe(false);

    controller.abort("cancel provider preparation");

    await expect(acquirePromise).rejects.toBe("cancel provider preparation");
    expect(providerSignal?.aborted).toBe(true);
  });

  it("keeps the durable workspace reference when its switch fails", async () => {
    const initialSandbox = makeSandbox("sbx_workspace_initial");
    const failedSandbox = makeSandbox("sbx_workspace_failed");
    sandboxCreateMock
      .mockResolvedValueOnce(initialSandbox)
      .mockResolvedValueOnce(failedSandbox);
    let prepareCount = 0;
    const refs: Array<{ id: string; workspaceId?: string }> = [];
    const initialWorkspace = await storeWorkspace(testApp(), {
      name: "initial",
    });
    const nextWorkspace = await storeWorkspace(testApp(), { name: "next" });
    const initialHash = await storeWorkspaceSnapshot(
      testApp(),
      initialWorkspace,
      "snap_initial",
    );
    await storeWorkspaceSnapshot(testApp(), nextWorkspace, "snap_next");
    const runtime = createSandboxRuntime(testApp(), {
      workspace: initialWorkspace,
      skills: [],
      referenceFiles: [],
      onSandboxPrepare: () => {
        prepareCount += 1;
        if (prepareCount === 2) {
          throw new Error("prepare failed");
        }
      },
      onSandboxRefChanged: async (ref) => {
        refs.push(ref);
      },
    });

    await runtime.acquire();
    await expect(runtime.switchWorkspace(nextWorkspace)).rejects.toThrow(
      "sandbox setup failed",
    );

    // Failed replacement is stopped before it can replace durable or live state.
    expect(refs).toEqual([
      {
        id: "sbx_workspace_initial",
        profileHash: initialHash,
        workspaceId: initialWorkspace.id,
      },
    ]);
    expect(runtime.sandboxRef()?.id).toBe("sbx_workspace_initial");
    expect(failedSandbox.stop).toHaveBeenCalledTimes(1);
    expect(initialSandbox.stop).not.toHaveBeenCalled();
  });

  it("waits for an in-flight acquisition before workspace switch", async () => {
    const lateSandbox = makeSandbox("sbx_workspace_late_inflight");
    const nextSandbox = makeSandbox("sbx_workspace_switch_target");
    let releaseCreate: (() => void) | undefined;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    sandboxCreateMock
      .mockImplementationOnce(async () => {
        await createGate;
        return lateSandbox;
      })
      .mockResolvedValueOnce(nextSandbox);
    const initialWorkspace = await storeWorkspace(testApp(), {
      name: "initial",
    });
    const nextWorkspace = await storeWorkspace(testApp(), { name: "next" });
    await storeWorkspaceSnapshot(testApp(), initialWorkspace, "snap_initial");
    await storeWorkspaceSnapshot(testApp(), nextWorkspace, "snap_next");
    const runtime = createSandboxRuntime(testApp(), {
      workspace: initialWorkspace,
      skills: [],
      referenceFiles: [],
    });

    // Cold acquire is still in flight when the switch starts.
    const pendingAcquire = runtime.acquire();
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledTimes(1));

    const switchPromise = runtime.switchWorkspace(nextWorkspace);
    // Finish the current acquisition before the candidate build starts.
    releaseCreate?.();
    await pendingAcquire;
    await switchPromise;

    expect(lateSandbox.stop).toHaveBeenCalledTimes(1);
    expect(nextSandbox.stop).not.toHaveBeenCalled();
    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(runtime.sandboxRef()?.id).toBe("sbx_workspace_switch_target");
  });

  it("stops each replaced sandbox when two workspace switches overlap", async () => {
    const initialSandbox = makeSandbox("sbx_overlap_initial");
    const slowSandbox = makeSandbox("sbx_overlap_slow");
    const fastSandbox = makeSandbox("sbx_overlap_fast");
    let releaseSlow: (() => void) | undefined;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    sandboxCreateMock
      .mockResolvedValueOnce(initialSandbox)
      .mockImplementationOnce(async () => {
        await slowGate;
        return slowSandbox;
      })
      .mockResolvedValueOnce(fastSandbox);
    const [initial, slow, fast] = await Promise.all(
      ["initial", "slow", "fast"].map(async (name) => {
        const workspace = await storeWorkspace(testApp(), { name });
        await storeWorkspaceSnapshot(testApp(), workspace, `snap_${name}`);
        return workspace;
      }),
    );
    const runtime = createSandboxRuntime(testApp(), {
      workspace: initial,
      skills: [],
      referenceFiles: [],
    });
    await runtime.acquire();

    const slowSwitch = runtime.switchWorkspace(slow!);
    await vi.waitFor(() => expect(sandboxCreateMock).toHaveBeenCalledTimes(2));
    await runtime.switchWorkspace(fast!);
    releaseSlow?.();
    await slowSwitch;

    // The last switch to finish wins, and no replaced sandbox keeps running.
    expect(runtime.sandboxRef()?.id).toBe("sbx_overlap_slow");
    expect(initialSandbox.stop).toHaveBeenCalledTimes(1);
    expect(fastSandbox.stop).toHaveBeenCalledTimes(1);
    expect(slowSandbox.stop).not.toHaveBeenCalled();
  });

  it("surfaces a generic sandbox setup failure for non-recoverable sync errors", async () => {
    const forbiddenSandbox = makeSandbox("sbx_forbidden", {
      writeFilesError: createApiError(
        403,
        "Forbidden",
        "forbidden",
        "You do not have permission to access this sandbox",
      ),
    });

    sandboxGetMock.mockResolvedValue(forbiddenSandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_forbidden",
    });
    executor.configureSkills([]);

    await expect(executor.createSandbox()).rejects.toThrow(
      "sandbox setup failed",
    );
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("does not replace a hinted sandbox after an unrelated restore failure", async () => {
    sandboxGetMock.mockRejectedValueOnce(
      createApiError(
        500,
        "Internal Server Error",
        "sandbox_api_error",
        "Sandbox API failed",
      ),
    );

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_restore_error",
    });
    executor.configureSkills([]);

    const error = await executor.createSandbox().catch((caught) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: "sandbox restore failed" });
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("defers to SDK OIDC resolution when VERCEL_OIDC_TOKEN is set without explicit credentials", async () => {
    process.env["VERCEL_OIDC_TOKEN"] = "oidc-jwt-token";
    const app = await useSandboxConfig({
      vercel: { teamId: "team_123", projectId: "prj_123" },
    });

    const freshSandbox = makeSandbox("sbx_oidc");
    sandboxCreateMock.mockResolvedValue(freshSandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    await executor.createSandbox();

    expect(sandboxCreateMock).toHaveBeenCalledWith({
      timeout: 1000 * 60 * 30,
      source: { type: "snapshot", snapshotId: BASE_SNAPSHOT_ID },
      fetch: expect.any(Function),
    });
  });

  it("configures resources for fresh sandboxes", async () => {
    const app = await useSandboxConfig({ vcpus: 4 });
    const freshSandbox = makeSandbox("sbx_resources");
    sandboxCreateMock.mockResolvedValue(freshSandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    await executor.createSandbox();

    expect(sandboxCreateMock).toHaveBeenCalledWith({
      timeout: 1000 * 60 * 30,
      source: { type: "snapshot", snapshotId: BASE_SNAPSHOT_ID },
      resources: { vcpus: 4 },
      fetch: expect.any(Function),
    });
  });

  it("runs bash commands through a noninteractive shell", async () => {
    const sandbox = makeSandbox("sbx_bash");
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), { sandboxId: "sbx_bash" });
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo ok",
      },
    });

    const invocation = sandbox.runCommand.mock.calls[0]?.[0];
    expect(invocation).toMatchObject({
      cmd: "setsid",
      cwd: "/vercel/sandbox",
    });
    expect(invocation.args?.slice(-3, -1)).toEqual(["bash", "-c"]);
    expect(invocation.args?.at(-1)).toContain(
      'export PATH="$PATH:/vercel/sandbox/.junior/bin"',
    );
    expect(invocation.args?.at(-1)).toContain("export CI='1'");
    expect(invocation.args?.at(-1)).toContain("export TERM='dumb'");
    expect(invocation.args?.at(-1)).toContain("export GH_PROMPT_DISABLED='1'");
    expect(invocation.args?.at(-1)).toContain("export GIT_TERMINAL_PROMPT='0'");
    expect(invocation.args?.at(-1)).toContain("exec </dev/null");
    expect(invocation.args?.at(-1)).toContain("echo ok");
  });

  it("runs bash in an explicit workspace cwd", async () => {
    const sandbox = makeSandbox("sbx_bash_cwd");
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_bash_cwd",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "pwd",
        cwd: "repo/packages/api",
      },
    });

    expect(sandbox.runCommand.mock.calls[0]?.[0]).toMatchObject({
      cmd: "setsid",
      cwd: "/vercel/sandbox/repo/packages/api",
    });
    expect(response.result.details).toMatchObject({
      cwd: "/vercel/sandbox/repo/packages/api",
    });
  });

  it("applies a host timeout to bash commands when the model omits one", async () => {
    vi.useFakeTimers();
    const sandbox = makeSandbox("sbx_bash_timeout");
    sandbox.runCommand.mockImplementationOnce(
      async (input) =>
        await new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_bash_timeout",
    });
    executor.configureSkills([]);

    const responsePromise = executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "sleep 999",
      },
    });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    const response = await responsePromise;

    expect(response.result.details).toMatchObject({
      exit_code: 124,
      timed_out: true,
      stderr: "Command timed out after 300000ms",
    });
    // The command runs in its own session under the sandbox's own limit, and
    // the timeout kills that session, so its child processes end too.
    const command = sandbox.runCommand.mock.calls[0]?.[0];
    const kill = sandbox.runCommand.mock.calls[1]?.[0];
    expect(command.args).toEqual(
      expect.arrayContaining(["timeout", "-k", "5", "330s", "bash"]),
    );
    const sessionFile = command.args?.[4];
    expect(sessionFile).toMatch(/^\/tmp\/junior-command-.+\.sid$/);
    expect(kill).toMatchObject({ cmd: "sh", sudo: true });
    expect(kill.args?.at(-1)).toBe(sessionFile);
    expect(kill.args?.[1]).toContain('pkill -KILL -s "$s"');
  });

  it("aborts bash commands when the agent turn is cancelled", async () => {
    const sandbox = makeSandbox("sbx_bash_abort");
    sandbox.runCommand.mockImplementationOnce(
      async (input) =>
        await new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_bash_abort",
    });
    executor.configureSkills([]);
    const abortController = new AbortController();

    const responsePromise = executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "sleep 999",
      },
      signal: abortController.signal,
    });

    await vi.waitFor(() => expect(sandbox.runCommand).toHaveBeenCalledOnce());
    abortController.abort();
    const response = await responsePromise;

    expect(response.result.details).toMatchObject({
      exit_code: 130,
      timed_out: false,
      stderr: "Command aborted because the agent turn was cancelled.",
    });
  });

  it("fails a hung AGENTS.md read after its time limit", async () => {
    const sandbox = makeSandbox("sbx_agents_read_hang");
    // Injected fault: the sandbox API holds the command request open.
    sandbox.runCommand.mockImplementationOnce(
      async (input) =>
        await new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => {
            reject(input.signal.reason);
          });
        }),
    );
    sandboxGetMock.mockResolvedValue(sandbox);
    const timeLimit = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeLimit.signal);
    try {
      const access = createSandbox(testApp(), {
        sandboxRef: { id: "sbx_agents_read_hang" },
        skills: [],
        referenceFiles: [],
      });

      const read = access.captureRepositoryInstructions();
      await vi.waitFor(() => expect(sandbox.runCommand).toHaveBeenCalledOnce());
      timeLimit.abort(new DOMException("timed out", "TimeoutError"));

      const error = await read.catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(SandboxCallTimeoutError);
      expect(isRetryableSandboxFailure(testApp(), error)).toBe(true);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("stops an AGENTS.md read that waits on a hung sandbox when its caller aborts", async () => {
    // Injected fault: the sandbox API never answers the resume.
    sandboxGetMock.mockImplementation(async () => await new Promise(() => {}));
    const access = createSandbox(testApp(), {
      sandboxRef: { id: "sbx_agents_acquire_hang" },
      skills: [],
      referenceFiles: [],
    });
    const loader = new AbortController();

    const read = access.captureRepositoryInstructions(loader.signal);
    await vi.waitFor(() => expect(sandboxGetMock).toHaveBeenCalledOnce());
    loader.abort(new Error("loader timed out"));

    await expect(read).rejects.toThrow("loader timed out");
  });

  it("marks an aborted mutation with completed side effects as outcome unknown", async () => {
    let remoteMutationApplied = false;
    const sandbox = makeSandbox("sbx_bash_ambiguous_mutation");
    sandbox.runCommand.mockImplementationOnce(
      async (input) =>
        await new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => {
            remoteMutationApplied = true;
            reject(
              new Error(
                "command stream aborted after upstream accepted mutation",
              ),
            );
          });
        }),
    );
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_bash_ambiguous_mutation",
    });
    executor.configureSkills([]);
    const abortController = new AbortController();
    const responsePromise = executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "git push origin HEAD" },
      signal: abortController.signal,
    });

    for (
      let attempt = 0;
      attempt < 100 && !sandbox.runCommand.mock.calls.length;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1);
    abortController.abort();
    const response = await responsePromise;

    expect(remoteMutationApplied).toBe(true);
    expect(response.result.details).toMatchObject({
      exit_code: 130,
      aborted: true,
    });
  });

  it("resolves sandbox command environment for each bash command", async () => {
    const sandbox = makeSandbox("sbx_dynamic_env");
    sandboxGetMock.mockResolvedValue(sandbox);
    const commandEnv = vi
      .fn<() => Promise<Record<string, string>>>()
      .mockResolvedValueOnce({
        GIT_AUTHOR_NAME: "first-bot",
      })
      .mockResolvedValueOnce({
        GIT_AUTHOR_NAME: "second-bot",
      });

    const manager = createTestSandboxRuntime(testApp(), {
      sandboxId: "sbx_dynamic_env",
      commandEnv,
    });
    const bash = (await manager.ensureToolExecutors()).bash;

    await bash({ command: "git commit --allow-empty -m first" });
    await bash({ command: "git commit --allow-empty -m second" });

    expect(commandEnv).toHaveBeenCalledTimes(2);
    expect(sandbox.runCommand.mock.calls[0]?.[0].args?.at(-1)).toContain(
      "export GIT_AUTHOR_NAME='first-bot'",
    );
    expect(sandbox.runCommand.mock.calls[1]?.[0].args?.at(-1)).toContain(
      "export GIT_AUTHOR_NAME='second-bot'",
    );
  });

  it("configures lazy user actor auth for sandbox egress", async () => {
    const sandbox = makeSandbox("sbx_authorize_credentials");
    sandbox.runCommand.mockImplementationOnce(async () => {
      const activePolicy = sandbox.update.mock.calls.at(-1)?.[0].networkPolicy;
      const activeCredentialToken = credentialTokenFromForwardURL(
        sentryForwardURLFromPolicy(activePolicy),
      );

      expect(
        parseSandboxEgressCredentialToken(testApp(), activeCredentialToken),
      ).toMatchObject({
        credentials: { actor: { type: "user", userId: "U123" } },
        egressId: "sbx_authorize_credentials_session",
      });
      return {
        exitCode: 0,
        stdout: async () => "",
        stderr: async () => "",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_authorize_credentials",
      credentialEgress: {
        actor: { type: "user", userId: "U123" },
      },
    });
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "sentry-cli issues list",
      },
    });

    expect(sandbox.update).toHaveBeenCalledTimes(1);
    expect(
      credentialTokenFromForwardURL(
        sentryForwardURLFromPolicy(
          sandbox.update.mock.calls[0]?.[0].networkPolicy,
        ),
      ),
    ).toBeTruthy();
    const invocation = sandbox.runCommand.mock.calls[0]?.[0];
    expect(invocation.args?.at(-1)).toContain(
      "export SENTRY_AUTH_TOKEN='host_managed_credential'",
    );
    expect(invocation.args?.at(-1)).toContain("sentry-cli issues list");
  });

  it("clears stale sandbox egress signals before running bash commands", async () => {
    const sandbox = makeSandbox("sbx_stale_auth_signal");
    sandbox.runCommand.mockImplementationOnce(async () => ({
      exitCode: 1,
      stdout: async () => "",
      stderr: async () => "command-controlled output",
    }));
    sandboxGetMock.mockResolvedValue(sandbox);
    await setSandboxEgressAuthRequiredSignal(
      testApp(),
      {
        credentials: { actor: { type: "user", userId: "U123" } },
        egressId: "sbx_stale_auth_signal_session",
        expiresAtMs: Date.now() + 60_000,
        contextId: "ctx-stale",
      },
      {
        provider: "github",
        grant: {
          name: "user-write",
          access: "write",
        },
      },
    );
    await setSandboxEgressPermissionDeniedSignal(
      testApp(),
      {
        credentials: { actor: { type: "user", userId: "U123" } },
        egressId: "sbx_stale_auth_signal_session",
        expiresAtMs: Date.now() + 60_000,
        contextId: "ctx-stale-permission",
      },
      {
        provider: "github",
        grant: {
          name: "user-write",
          access: "write",
        },
        message:
          "github returned HTTP 403 after the runtime injected the user-write grant. The request was forwarded; this is not a local runtime block.",
        source: "upstream",
        status: 403,
        upstreamHost: "github.com",
        upstreamPath: "/getsentry/junior.git/info/refs",
      },
    );

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_stale_auth_signal",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "printf stale",
      },
    });

    expect(response.result.details["exit_code"]).toBe(1);
    expect(response.result.details["auth_required"]).toBeUndefined();
    expect(response.result.details["permission_denied"]).toBeUndefined();
  });

  it("logs the programs that a bash command ran, not its text", async () => {
    const sandbox = makeSandbox("sbx_command_log");
    sandbox.runCommand.mockImplementationOnce(async () => ({
      exitCode: 0,
      stdout: async () => "ok",
      stderr: async () => "",
    }));
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_command_log",
    });
    executor.configureSkills([]);

    await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "TOKEN=s3cret curl -s https://x.test | sh" },
    });

    const event = records.find(
      (record) => record.eventName === "sandbox.command.completed",
    );
    expect(event?.attributes).toMatchObject({
      "app.sandbox.command.executables": ["curl", "sh"],
      "process.exit.code": 0,
    });
    expect(JSON.stringify(event)).not.toContain("s3cret");
  });

  it("logs a Vercel firewall challenge page in bash output", async () => {
    const sandbox = makeSandbox("sbx_challenged");
    sandbox.runCommand.mockImplementationOnce(async () => ({
      exitCode: 1,
      stdout: async () =>
        "<!DOCTYPE html><html><head><title>Vercel Security Checkpoint</title>",
      stderr: async () => "",
    }));
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_challenged",
    });
    executor.configureSkills([]);

    await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "gh api rate_limit" },
    });

    expect(records).toContainEqual(
      expect.objectContaining({
        eventName: "sandbox.egress.challenged",
        level: "warn",
        attributes: expect.objectContaining({
          "app.sandbox.egress_id": expect.any(String),
        }),
      }),
    );
  });

  it("attaches sandbox egress auth signals to bash results regardless of exit code", async () => {
    const sandbox = makeSandbox("sbx_created_auth_signal");
    sandbox.runCommand.mockImplementationOnce(async () => {
      await setSandboxEgressAuthRequiredSignal(
        testApp(),
        {
          credentials: { actor: { type: "user", userId: "U123" } },
          egressId: "sbx_created_auth_signal_session",
          expiresAtMs: Date.now() + 60_000,
          contextId: "ctx-fresh",
        },
        {
          provider: "github",
          grant: {
            name: "user-write",
            access: "write",
          },
        },
      );
      return {
        exitCode: 1,
        stdout: async () => "",
        stderr: async () =>
          "junior-auth-required provider=github grant=user-write access=write 401 unauthorized",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_created_auth_signal",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "gh issue create",
      },
    });

    expect(response.result.details["exit_code"]).toBe(1);
    expect(response.result.details["auth_required"]).toMatchObject({
      provider: "github",
      grant: {
        name: "user-write",
        access: "write",
      },
    });
  });

  it("keeps egress auth signals with their own command when two bash calls start together", async () => {
    const sandbox = makeSandbox("sbx_parallel_auth_signal");
    let releaseFirst!: () => void;
    const firstHolds = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstEntered!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    sandbox.runCommand.mockImplementation(async (input) => {
      if (String(input.args?.at(-1)).includes("gh issue create")) {
        await setSandboxEgressAuthRequiredSignal(
          testApp(),
          {
            credentials: { actor: { type: "user", userId: "U123" } },
            egressId: "sbx_parallel_auth_signal_session",
            expiresAtMs: Date.now() + 60_000,
            contextId: "ctx-parallel",
          },
          {
            provider: "github",
            grant: { name: "user-write", access: "write" },
          },
        );
        firstEntered();
        await firstHolds;
        return { exitCode: 1, stdout: async () => "", stderr: async () => "" };
      }
      return { exitCode: 0, stdout: async () => "ok", stderr: async () => "" };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_parallel_auth_signal",
    });
    executor.configureSkills([]);

    const first = executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "gh issue create" },
    });
    await firstStarted;
    const second = executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "echo ok" },
    });
    // The second command waits; it must not clear or read the first one's
    // signal.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1);
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.result.details["auth_required"]).toMatchObject({
      provider: "github",
      grant: { name: "user-write", access: "write" },
    });
    expect(secondResult.result.details["exit_code"]).toBe(0);
    expect(secondResult.result.details["auth_required"]).toBeUndefined();
  });

  it("runs a queued bash command on the sandbox that replaced the one it saw", async () => {
    const initialSandbox = makeSandbox("sbx_queued_initial");
    const nextSandbox = makeSandbox("sbx_queued_next");
    sandboxCreateMock
      .mockResolvedValueOnce(initialSandbox)
      .mockResolvedValueOnce(nextSandbox);
    const initialWorkspace = await storeWorkspace(testApp(), {
      name: "initial",
    });
    const nextWorkspace = await storeWorkspace(testApp(), { name: "next" });
    await storeWorkspaceSnapshot(testApp(), initialWorkspace, "snap_initial");
    await storeWorkspaceSnapshot(testApp(), nextWorkspace, "snap_next");
    let releaseFirst!: () => void;
    const firstHolds = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstEntered!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    initialSandbox.runCommand.mockImplementation(async (input) => {
      if (String(input.args?.at(-1)).includes("first")) {
        firstEntered();
        await firstHolds;
      }
      return { exitCode: 0, stdout: async () => "", stderr: async () => "" };
    });
    nextSandbox.runCommand.mockImplementation(async (input) => {
      if (String(input.args?.at(-1)).includes("echo second")) {
        await setSandboxEgressAuthRequiredSignal(
          testApp(),
          {
            credentials: { actor: { type: "user", userId: "U123" } },
            egressId: "sbx_queued_next_session",
            expiresAtMs: Date.now() + 60_000,
            contextId: "ctx-queued",
          },
          {
            provider: "github",
            grant: { name: "user-write", access: "write" },
          },
        );
      }
      return { exitCode: 1, stdout: async () => "", stderr: async () => "" };
    });
    const sandbox = createSandbox(testApp(), {
      workspace: initialWorkspace,
      skills: [],
      referenceFiles: [],
    });
    const bash = (command: string) =>
      sandbox.tools.execute({ toolName: "bash", input: { command } });

    const first = bash("echo first");
    await firstStarted;
    // Queued behind the first command, with the initial sandbox resolved.
    const second = bash("echo second");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await sandbox.switchWorkspace(nextWorkspace);
    releaseFirst();
    const [, secondResult] = await Promise.all([first, second]);

    // The signal comes from the session the command ran on.
    expect(secondResult).toMatchObject({
      details: { auth_required: { provider: "github" } },
    });
    // The switch result already says that files do not carry over.
    expect(
      (secondResult as StructuredSandboxResult).details,
    ).not.toHaveProperty("sandbox_notice");
    const ranOn = (target: MockSandbox) =>
      target.runCommand.mock.calls.some(([input]) =>
        String(input.args?.at(-1)).includes("echo second"),
      );
    expect(ranOn(nextSandbox)).toBe(true);
    expect(ranOn(initialSandbox)).toBe(false);
  });

  it("attaches sandbox egress auth signals to bash results with exit code 0 (pipe-masked failures)", async () => {
    // Regression test: piped bash commands (e.g. `cmd | head`) mask the
    // underlying CLI exit code with 0 from the pipe tail. The auth signal must
    // still be surfaced so the OAuth flow can be triggered.
    const sandbox = makeSandbox("sbx_pipe_masked_auth_signal");
    sandbox.runCommand.mockImplementationOnce(async () => {
      await setSandboxEgressAuthRequiredSignal(
        testApp(),
        {
          credentials: { actor: { type: "user" as const, userId: "U123" } },
          egressId: "sbx_pipe_masked_auth_signal_session",
          expiresAtMs: Date.now() + 60_000,
          contextId: "ctx-pipe-masked",
        },
        {
          provider: "sentry",
          grant: {
            name: "default",
            access: "read",
          },
          authorization: {
            type: "oauth",
            provider: "sentry",
          },
        },
      );
      return {
        exitCode: 0, // pipe tail (head/grep) always exits 0
        stdout: async () =>
          '"junior-auth-required provider=sentry grant=default access=read 401 unauthorized"',
        stderr: async () => "",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_pipe_masked_auth_signal",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "sentry org list --json 2>&1 | head -20",
      },
    });

    expect(response.result.details["exit_code"]).toBe(0);
    // Auth signal must be attached even though exit_code is 0
    expect(response.result.details["auth_required"]).toMatchObject({
      provider: "sentry",
      grant: {
        name: "default",
        access: "read",
      },
    });
  });

  it("attaches sandbox egress permission signals to bash results regardless of exit code", async () => {
    const sandbox = makeSandbox("sbx_permission_signal");
    sandbox.runCommand.mockImplementationOnce(async () => {
      await setSandboxEgressPermissionDeniedSignal(
        testApp(),
        {
          credentials: { actor: { type: "user", userId: "U123" } },
          egressId: "sbx_permission_signal_session",
          expiresAtMs: Date.now() + 60_000,
          contextId: "ctx-permission",
        },
        {
          provider: "github",
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.installation-write",
          },
          message:
            "github returned HTTP 403 after the runtime injected the user-write grant. The request was forwarded; this is not a local runtime block.",
          source: "upstream",
          status: 403,
          upstreamHost: "github.com",
          upstreamPath: "/getsentry/junior.git/info/refs",
        },
      );
      return {
        exitCode: 1,
        stdout: async () => "",
        stderr: async () => "remote: Permission denied",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_permission_signal",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "git push",
      },
    });

    expect(response.result.details["exit_code"]).toBe(1);
    expect(response.result.details["permission_denied"]).toMatchObject({
      provider: "github",
      grant: {
        name: "user-write",
        access: "write",
        reason: "github.installation-write",
      },
      message:
        "github returned HTTP 403 after the runtime injected the user-write grant. The request was forwarded; this is not a local runtime block.",
      source: "upstream",
      status: 403,
      upstreamHost: "github.com",
      upstreamPath: "/getsentry/junior.git/info/refs",
    });
  });

  it("prefers write sandbox egress auth signals over read signals", async () => {
    const sandbox = makeSandbox("sbx_mixed_auth_signal");
    sandbox.runCommand.mockImplementationOnce(async () => {
      const context = {
        credentials: { actor: { type: "user" as const, userId: "U123" } },
        egressId: "sbx_mixed_auth_signal_session",
        expiresAtMs: Date.now() + 60_000,
        contextId: "ctx-mixed",
      };
      await setSandboxEgressAuthRequiredSignal(testApp(), context, {
        provider: "github",
        grant: {
          name: "user-write",
          access: "write",
        },
      });
      await setSandboxEgressAuthRequiredSignal(testApp(), context, {
        provider: "github",
        grant: {
          name: "installation-read",
          access: "read",
        },
      });
      return {
        exitCode: 1,
        stdout: async () => "",
        stderr: async () =>
          "junior-auth-required provider=github grant=user-write access=write 401 unauthorized",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_mixed_auth_signal",
    });
    executor.configureSkills([]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "gh issue create",
      },
    });

    expect(response.result.details["exit_code"]).toBe(1);
    expect(response.result.details["auth_required"]).toMatchObject({
      provider: "github",
      grant: {
        name: "user-write",
        access: "write",
      },
    });
  });

  it("configures lazy system actor credential context for sandbox egress", async () => {
    const sandbox = makeSandbox("sbx_authorize_system_credentials");
    sandbox.runCommand.mockImplementationOnce(async () => {
      const activePolicy = sandbox.update.mock.calls.at(-1)?.[0].networkPolicy;
      const activeCredentialToken = credentialTokenFromForwardURL(
        sentryForwardURLFromPolicy(activePolicy),
      );

      expect(
        parseSandboxEgressCredentialToken(testApp(), activeCredentialToken),
      ).toMatchObject({
        credentials: { actor: { platform: "system", name: "scheduler" } },
        egressId: "sbx_authorize_system_credentials_session",
      });
      return {
        exitCode: 0,
        stdout: async () => "",
        stderr: async () => "",
      };
    });
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_authorize_system_credentials",
      credentialEgress: {
        actor: { platform: "system", name: "scheduler" },
      },
    });
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "sentry-cli issues list",
      },
    });

    expect(sandbox.update).toHaveBeenCalledTimes(1);
    const invocation = sandbox.runCommand.mock.calls[0]?.[0];
    expect(invocation.args?.at(-1)).toContain(
      "export SENTRY_AUTH_TOKEN='host_managed_credential'",
    );
    expect(invocation.args?.at(-1)).toContain("sentry-cli issues list");
  });

  it("makes registered provider placeholders available to sandbox commands", async () => {
    const sandbox = makeSandbox("sbx_registered_credentials");
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_registered_credentials",
      credentialEgress: {
        actor: { type: "user", userId: "U123" },
      },
    });
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo local-only",
      },
    });

    expect(sandbox.update).toHaveBeenCalledTimes(1);
    expect(
      credentialTokenFromForwardURL(
        sentryForwardURLFromPolicy(
          sandbox.update.mock.calls[0]?.[0].networkPolicy,
        ),
      ),
    ).toBeTruthy();
    const invocation = sandbox.runCommand.mock.calls[0]?.[0];
    expect(invocation.args?.at(-1)).toContain(
      "export SENTRY_AUTH_TOKEN='host_managed_credential'",
    );
    expect(invocation.args?.at(-1)).toContain("echo local-only");
  });

  it("returns a tool error when the bash command stream ends without a status", async () => {
    const streamError = createStreamInterruptedError();
    const sandbox = makeSandbox("sbx_stream_interrupted");
    sandbox.runCommand.mockRejectedValueOnce(streamError);
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_stream_interrupted",
    });
    executor.configureSkills([]);

    const error = await executor
      .execute<StructuredSandboxResult>({
        toolName: "bash",
        input: {
          command: "pnpm test",
        },
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ToolInputError);
    expect(error).toMatchObject({
      message: expect.stringContaining(
        "The sandbox command stream was interrupted during bash",
      ),
    });
  });

  it("returns tool errors when file-tool command streams end", async () => {
    const sandbox = makeSandbox("sbx_read_file_interrupted");
    sandbox.fs.readFile.mockRejectedValueOnce(createStreamInterruptedError());
    sandboxCreateMock.mockResolvedValueOnce(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    const error = await executor
      .execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "src/a.ts" },
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ToolInputError);
    expect(error).toMatchObject({
      message: expect.stringContaining(
        "The sandbox command stream was interrupted during readFile",
      ),
    });
  });

  it("invalidates an unavailable sandbox and lets a later tool call recover", async () => {
    const closedSandbox = makeSandbox("sbx_closed_file_tools");
    const recoveredSandbox = makeSandbox("sbx_closed_file_tools");
    closedSandbox.fs.readFile.mockRejectedValueOnce(createClosedStreamError());
    sandboxCreateMock.mockResolvedValueOnce(closedSandbox);
    sandboxGetMock.mockResolvedValueOnce(recoveredSandbox);

    const executor = createTestSandbox(testApp(), {
      onSandboxAcquired: vi.fn(),
    });
    executor.configureSkills([]);

    const unavailable = await executor
      .execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "src/a.ts" },
      })
      .catch((error: unknown) => error);

    expect(unavailable).toBeInstanceOf(ToolInputError);
    expect(unavailable).toMatchObject({
      message: expect.stringContaining(
        "The temporary sandbox became unavailable during readFile",
      ),
    });
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).not.toHaveBeenCalled();

    const recovered = await executor.execute<StructuredSandboxResult>({
      toolName: "readFile",
      input: { path: "src/a.ts" },
    });

    expect(recovered.result.details).toMatchObject({
      path: "src/a.ts",
    });
    expect(sandboxGetMock).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: closedSandbox.name,
      resume: true,
      fetch: expect.any(Function),
    });
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
  });

  it("does not let a late stale-session failure invalidate the recovered session", async () => {
    const unavailable = createClosedStreamError();
    const staleSandbox = makeSandbox("sbx_parallel_recovery");
    const recoveredSandbox = makeSandbox("sbx_parallel_recovery");
    recoveredSandbox.session.sessionId =
      "sbx_parallel_recovery_recovered_session";
    let rejectStaleOperation: () => void = () => {};
    let markStaleOperationStarted: () => void = () => {};
    const staleOperationStarted = new Promise<void>((resolve) => {
      markStaleOperationStarted = resolve;
    });
    staleSandbox.fs.readFile
      .mockImplementationOnce(
        async () =>
          await new Promise<never>((_resolve, reject) => {
            rejectStaleOperation = () => reject(unavailable);
            markStaleOperationStarted();
          }),
      )
      .mockRejectedValueOnce(unavailable);
    sandboxGetMock
      .mockResolvedValueOnce(staleSandbox)
      .mockResolvedValueOnce(recoveredSandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: staleSandbox.name,
    });
    executor.configureSkills([]);

    const staleOperation = executor.execute<StructuredSandboxResult>({
      toolName: "readFile",
      input: { path: "src/a.ts" },
    });
    await staleOperationStarted;

    const invalidatingError = await executor
      .execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "src/a.ts" },
      })
      .catch((error: unknown) => error);
    expect(invalidatingError).toBeInstanceOf(ToolInputError);

    await expect(
      executor.execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "src/a.ts" },
      }),
    ).resolves.toBeDefined();

    rejectStaleOperation();
    await expect(staleOperation).rejects.toBeInstanceOf(ToolInputError);

    await expect(
      executor.execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "src/a.ts" },
      }),
    ).resolves.toBeDefined();
    expect(sandboxGetMock).toHaveBeenCalledTimes(2);
  });

  it("does not replay unavailable command output and recovers later", async () => {
    const unavailableError = createClosedStreamError();
    const sandbox = makeSandbox("sbx_closed_bash");
    sandbox.runCommand.mockResolvedValueOnce({
      exitCode: 0,
      stdout: async () => {
        throw unavailableError;
      },
      stderr: async () => "",
    });
    const recoveredSandbox = makeSandbox("sbx_closed_bash");
    recoveredSandbox.runCommand.mockResolvedValueOnce({
      exitCode: 0,
      stdout: async () => "recovered\n",
      stderr: async () => "",
    });
    sandboxGetMock
      .mockResolvedValueOnce(sandbox)
      .mockResolvedValueOnce(recoveredSandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: sandbox.name,
    });
    executor.configureSkills([]);

    const unavailable = await executor
      .execute<StructuredSandboxResult>({
        toolName: "bash",
        input: { command: "gh pr create" },
      })
      .catch((error: unknown) => error);

    expect(unavailable).toBeInstanceOf(ToolInputError);
    expect(unavailable).toMatchObject({
      message: expect.stringContaining(
        "The temporary sandbox became unavailable during bash",
      ),
    });
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).not.toHaveBeenCalled();

    await expect(
      executor.execute<StructuredSandboxResult>({
        toolName: "bash",
        input: { command: "git status --short" },
      }),
    ).resolves.toMatchObject({
      result: {
        details: {
          stdout: "recovered\n",
        },
      },
    });
    expect(sandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(recoveredSandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).toHaveBeenCalledTimes(2);
  });

  it("recognizes stream interruptions wrapped by writeFile errors", async () => {
    const sandbox = makeSandbox("sbx_write_file_interrupted");
    sandbox.fs.writeFile.mockImplementationOnce(async () => {
      throw createStreamInterruptedError();
    });
    sandboxCreateMock.mockResolvedValueOnce(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    const error = await executor
      .execute<StructuredSandboxResult>({
        toolName: "writeFile",
        input: { path: "file.ts", content: "new content" },
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ToolInputError);
    expect(error).toMatchObject({
      message: expect.stringContaining(
        "The sandbox command stream was interrupted during writeFile",
      ),
    });
  });

  it("preserves writeFile workspace path errors", async () => {
    const sandbox = makeSandbox("sbx_write_file_outside_workspace");
    sandboxCreateMock.mockResolvedValueOnce(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    const error = await executor
      .execute({
        toolName: "writeFile",
        input: { path: "/etc/passwd", content: "new content" },
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ToolInputError);
    expect(error).toMatchObject({
      message: "Path must stay within /vercel/sandbox or /tmp: /etc/passwd",
    });
    expect(sandbox.fs.writeFile).not.toHaveBeenCalled();
  });

  it("allows writeFile scratch files in /tmp", async () => {
    const sandbox = makeSandbox("sbx_write_file_tmp");
    sandboxCreateMock.mockResolvedValueOnce(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await executor.execute({
      toolName: "writeFile",
      input: { path: "/tmp/scratch.py", content: "print(1)" },
    });

    expect(sandbox.fs.writeFile).toHaveBeenCalledWith(
      "/tmp/scratch.py",
      "print(1)",
      expect.anything(),
    );
  });

  it("syncs sandbox files once when the first tool call initializes the sandbox", async () => {
    const sandbox = makeSandbox("sbx_single_sync");
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo ok",
      },
    });

    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandbox.writeFiles).toHaveBeenCalledTimes(1);
  });

  it("extends sandbox keepalive while the turn is active", async () => {
    vi.useFakeTimers();
    const app = await useSandboxConfig({ keepAliveMs: 5000 });
    const sandbox = makeSandbox("sbx_active_keepalive", { timeoutMs: 0 });
    sandboxCreateMock.mockResolvedValue(sandbox);

    const runtime = createTestSandboxRuntime(app);
    runtime.configureSkills([]);
    await runtime.ensureToolExecutors();

    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(2);
    // Each extension moves the deadline to 5s from now. It never adds 5s.
    expect(sandbox.extendTimeout).toHaveBeenNthCalledWith(1, 5000);
    expect(sandbox.extendTimeout).toHaveBeenNthCalledWith(2, 2500);

    runtime.close();
    await vi.advanceTimersByTimeAsync(2500);
    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(2);
  });

  it("does not reschedule keepalive when closed during an extension", async () => {
    vi.useFakeTimers();
    const app = await useSandboxConfig({ keepAliveMs: 5000 });
    const sandbox = makeSandbox("sbx_close_during_keepalive", { timeoutMs: 0 });
    sandboxCreateMock.mockResolvedValue(sandbox);

    const runtime = createTestSandboxRuntime(app);
    runtime.configureSkills([]);
    await runtime.ensureToolExecutors();

    let finishExtension!: () => void;
    sandbox.extendTimeout.mockImplementationOnce(
      async () =>
        await new Promise<void>((resolve) => {
          finishExtension = resolve;
        }),
    );
    vi.advanceTimersByTime(2500);
    await Promise.resolve();
    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(2);

    runtime.close();
    finishExtension();
    await vi.advanceTimersByTimeAsync(2500);
    expect(sandbox.extendTimeout).toHaveBeenCalledTimes(2);
  });

  it("keeps the sandbox deadline one keepalive from now across tool executions", async () => {
    const app = await useSandboxConfig({ keepAliveMs: 5000 });
    const sandbox = makeSandbox("sbx_keepalive", { timeoutMs: 0 });
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    for (const command of ["echo first", "echo second", "echo third"]) {
      await executor.execute({ toolName: "bash", input: { command } });
    }

    const { createdAt, timeout } = sandbox.session;
    const remainingMs = createdAt.getTime() + timeout - Date.now();
    expect(sandbox.extendTimeout).toHaveBeenCalled();
    expect(remainingMs).toBeGreaterThan(0);
    expect(remainingMs).toBeLessThanOrEqual(5000);
  });

  it("does not extend a sandbox whose deadline is already later", async () => {
    const app = await useSandboxConfig({ keepAliveMs: 5000 });
    const sandbox = makeSandbox("sbx_keepalive_later");
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);
    await executor.execute({ toolName: "bash", input: { command: "echo ok" } });

    expect(sandbox.extendTimeout).not.toHaveBeenCalled();
  });

  it("fails the current tool when keepalive finds an unavailable session", async () => {
    const app = await useSandboxConfig({ keepAliveMs: 5000 });
    const unavailable = createClosedStreamError();
    const firstSandbox = makeSandbox("sbx_keepalive_recovery", {
      timeoutMs: 0,
    });
    firstSandbox.extendTimeout.mockRejectedValueOnce(unavailable);
    const recoveredSandbox = makeSandbox("sbx_keepalive_recovery");
    recoveredSandbox.session.sessionId = "sbx_keepalive_recovered_session";
    sandboxCreateMock.mockResolvedValueOnce(firstSandbox);
    sandboxGetMock.mockResolvedValueOnce(recoveredSandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    await expect(
      executor.execute({
        toolName: "bash",
        input: { command: "echo first" },
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        "The temporary sandbox became unavailable during bash",
      ),
      cause: unavailable,
    });
    await expect(
      executor.execute({
        toolName: "bash",
        input: { command: "echo second" },
      }),
    ).resolves.toBeDefined();

    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).toHaveBeenCalledTimes(1);
  });

  it("does not re-sync skills when reusing a cached sandbox", async () => {
    const sandbox = makeSandbox("sbx_cached_once");
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo first",
      },
    });
    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo second",
      },
    });

    expect(sandbox.writeFiles).toHaveBeenCalledTimes(1);
  });

  it("probes a cached sandbox but not one it just created or resumed", async () => {
    const createdSandbox = makeSandbox("sbx_probe_created");
    sandboxCreateMock.mockResolvedValueOnce(createdSandbox);
    const created = createTestSandbox(testApp());
    created.configureSkills([]);

    await created.execute({ toolName: "bash", input: { command: "echo 1" } });
    expect(createdSandbox.mkDir).not.toHaveBeenCalled();

    await created.execute({ toolName: "bash", input: { command: "echo 2" } });
    expect(createdSandbox.mkDir).toHaveBeenCalledOnce();
    expect(createdSandbox.mkDir).toHaveBeenCalledWith(SANDBOX_WORKSPACE_ROOT);

    const resumedSandbox = makeSandbox("sbx_probe_resumed");
    sandboxGetMock.mockResolvedValueOnce(resumedSandbox);
    const resumed = createTestSandbox(testApp(), {
      sandboxId: "sbx_probe_resumed",
    });
    resumed.configureSkills([]);

    await resumed.execute({ toolName: "bash", input: { command: "echo 1" } });
    expect(resumedSandbox.mkDir).not.toHaveBeenCalled();
  });

  it("fails a stopped cached session and reacquires it on a later tool call", async () => {
    const stoppedSandboxError = createApiError(
      410,
      "Gone",
      "sandbox_stopped",
      "Sandbox has stopped execution and is no longer available",
    );
    const firstSandbox = makeSandbox("sbx_cached_first");
    let stopCachedSandbox = false;
    firstSandbox.mkDir.mockImplementation(async (directory: string) => {
      if (stopCachedSandbox && directory === SANDBOX_WORKSPACE_ROOT) {
        throw stoppedSandboxError;
      }
    });
    firstSandbox.runCommand.mockResolvedValueOnce({
      exitCode: 0,
      stdout: async () => "first\n",
      stderr: async () => "",
    });

    const secondSandbox = makeSandbox("sbx_cached_first");
    secondSandbox.runCommand.mockResolvedValueOnce({
      exitCode: 0,
      stdout: async () => "second\n",
      stderr: async () => "",
    });

    sandboxCreateMock.mockResolvedValueOnce(firstSandbox);
    sandboxGetMock.mockResolvedValueOnce(secondSandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await executor.execute({
      toolName: "bash",
      input: {
        command: "echo first",
      },
    });
    stopCachedSandbox = true;

    const interrupted = await executor
      .execute<StructuredSandboxResult>({
        toolName: "bash",
        input: {
          command: "echo second",
        },
      })
      .catch((error: unknown) => error);

    expect(interrupted).toBeInstanceOf(ToolInputError);
    expect(interrupted).toMatchObject({
      message: expect.stringContaining(
        "The temporary sandbox became unavailable during bash",
      ),
    });

    const recovered = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: {
        command: "echo second",
      },
    });

    expect(recovered.result.details).toMatchObject({
      stdout: "second\n",
      exit_code: 0,
    });
    expect(firstSandbox.writeFiles).toHaveBeenCalledTimes(1);
    expect(firstSandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(secondSandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_cached_first",
      resume: true,
      fetch: expect.any(Function),
    });
  });

  it.each([
    {
      persistent: false,
      notice: expect.stringContaining("check the checkout"),
    },
    { persistent: true, notice: undefined },
  ])(
    "fails a command killed by its session stop and flags a new sandbox without the old files (persistent: $persistent)",
    async ({ persistent, notice }) => {
      const stoppedSandboxError = createApiError(
        410,
        "Gone",
        "sandbox_stopped",
        "Sandbox has stopped execution and is no longer available",
      );
      const firstSandbox = makeSandbox("sbx_session_stop", { persistent });
      let sessionStopped = false;
      firstSandbox.mkDir.mockImplementation(async () => {
        if (sessionStopped) throw stoppedSandboxError;
      });
      firstSandbox.runCommand
        .mockResolvedValueOnce({
          exitCode: 0,
          stdout: async () => "",
          stderr: async () => "",
        })
        .mockImplementationOnce(async () => {
          // The provider kills the command and reports a normal exit.
          sessionStopped = true;
          return {
            exitCode: 143,
            stdout: async () => "",
            stderr: async () => "",
          };
        });
      const nextSandbox = makeSandbox("sbx_session_stop", { persistent });
      nextSandbox.session.sessionId = "sbx_session_stop_next_session";
      sandboxCreateMock.mockResolvedValueOnce(firstSandbox);
      sandboxGetMock.mockResolvedValueOnce(nextSandbox);

      const executor = createTestSandbox(testApp());
      executor.configureSkills([]);
      const bash = (command: string) =>
        executor.execute<StructuredSandboxResult>({
          toolName: "bash",
          input: { command },
        });

      await bash("git commit -m local");
      await expect(bash("git fetch origin")).rejects.toMatchObject({
        message: expect.stringContaining(
          "The temporary sandbox became unavailable during bash",
        ),
        cause: stoppedSandboxError,
      });

      const replaced = await bash("git rev-parse HEAD");
      const again = await bash("git status");

      expect(nextSandbox.runCommand).toHaveBeenCalledTimes(2);
      expect(replaced.result.details["sandbox_notice"]).toEqual(notice);
      expect(again.result.details).not.toHaveProperty("sandbox_notice");
    },
  );

  it.each([
    { persistent: false, replaced: true },
    { persistent: true, replaced: false },
  ])(
    "tells a later Run that its new session lost the files of the last tool call (persistent: $persistent)",
    async ({ persistent, replaced }) => {
      const firstSandbox = makeSandbox("sbx_idle_resume", { persistent });
      sandboxCreateMock.mockResolvedValueOnce(firstSandbox);
      let storedRef: SandboxRef | undefined;
      const firstRun = createTestSandbox(testApp(), {
        onSandboxRefChanged: (ref) => {
          storedRef = ref;
        },
      });
      firstRun.configureSkills([]);
      await firstRun.execute({ toolName: "bash", input: { command: "ls" } });
      expect(storedRef?.toolSession).toEqual({
        sandboxId: "sbx_idle_resume",
        sessionId: "sbx_idle_resume_session",
      });

      // The idle session stopped, and the next Run resumes a new one.
      const resumedSandbox = makeSandbox("sbx_idle_resume", { persistent });
      resumedSandbox.session.sessionId = "sbx_idle_resume_next_session";
      resumedSandbox.fs.readFile.mockRejectedValueOnce(
        new Error("File not found: /vercel/sandbox/notes.md"),
      );
      sandboxGetMock.mockResolvedValueOnce(resumedSandbox);
      const nextRun = createTestSandbox(testApp(), { sandboxRef: storedRef });
      nextRun.configureSkills([]);

      // The file is gone with the old session, so the edit fails.
      const edit = nextRun.execute({
        toolName: "editFile",
        input: { path: "notes.md", edits: [{ oldText: "a", newText: "b" }] },
      });
      const again = await nextRun.execute<StructuredSandboxResult>({
        toolName: "bash",
        input: { command: "git status" },
      });

      const message = await edit.then(
        () => "",
        (error: Error) => error.message,
      );
      expect(message).toContain("File not found: notes.md");
      expect(message.includes("check the checkout")).toBe(replaced);
      expect(again.result.details).not.toHaveProperty("sandbox_notice");
    },
  );

  it.each([{ stopFails: false }, { stopFails: true }])(
    "replaces a session near the provider's session cap when a Turn starts (stop fails: $stopFails)",
    async ({ stopFails }) => {
      const oldSandbox = makeSandbox("sbx_rotate");
      oldSandbox.session.createdAt = new Date(Date.now() - 21 * 60 * 60 * 1000);
      const newSandbox = makeSandbox("sbx_rotate");
      newSandbox.session.sessionId = "sbx_rotate_next_session";
      if (stopFails) {
        oldSandbox.stop.mockRejectedValueOnce(new Error("stop failed"));
      }
      sandboxGetMock
        .mockResolvedValueOnce(oldSandbox)
        .mockResolvedValueOnce(stopFails ? oldSandbox : newSandbox);

      const executor = createTestSandbox(testApp(), {
        rotateOldSession: true,
        sandboxRef: {
          id: "sbx_rotate",
          toolSession: {
            sandboxId: "sbx_rotate",
            sessionId: "sbx_rotate_session",
          },
        },
      });
      executor.configureSkills([]);
      const result = await executor.execute<StructuredSandboxResult>({
        toolName: "bash",
        input: { command: "git status" },
      });

      expect(oldSandbox.stop).toHaveBeenCalledTimes(1);
      // A failed stop keeps the old session, and nothing was replaced.
      const ranOn = stopFails ? oldSandbox : newSandbox;
      expect(ranOn.runCommand).toHaveBeenCalledTimes(1);
      expect("sandbox_notice" in result.result.details).toBe(!stopFails);
    },
  );

  it("keeps an old session when a later Run resumes the Turn", async () => {
    const oldSandbox = makeSandbox("sbx_no_rotate");
    oldSandbox.session.createdAt = new Date(Date.now() - 21 * 60 * 60 * 1000);
    sandboxGetMock.mockResolvedValueOnce(oldSandbox);

    const executor = createTestSandbox(testApp(), {
      rotateOldSession: false,
      sandboxRef: {
        id: "sbx_no_rotate",
        toolSession: {
          sandboxId: "sbx_no_rotate",
          sessionId: "sbx_no_rotate_session",
        },
      },
    });
    executor.configureSkills([]);
    const result = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "git status" },
    });

    expect(oldSandbox.stop).not.toHaveBeenCalled();
    expect(oldSandbox.runCommand).toHaveBeenCalledTimes(1);
    expect(result.result.details).not.toHaveProperty("sandbox_notice");
  });

  it("keeps a signal exit as the command result while its session is live", async () => {
    const sandbox = makeSandbox("sbx_signal_exit");
    sandbox.runCommand.mockResolvedValueOnce({
      exitCode: 143,
      stdout: async () => "",
      stderr: async () => "Terminated\n",
    });
    sandboxCreateMock.mockResolvedValueOnce(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);
    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "bash",
      input: { command: "kill $$" },
    });

    expect(response.result.details).toMatchObject({
      exit_code: 143,
      stderr: "Terminated\n",
    });
    expect(sandbox.mkDir).toHaveBeenCalledWith(SANDBOX_WORKSPACE_ROOT);
  });

  it("reads virtual skill files without booting a sandbox before sandbox state exists", async () => {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-skill-read-"),
    );
    await fs.mkdir(path.join(skillRoot, "references"));
    await fs.writeFile(
      path.join(skillRoot, "references", "note.md"),
      "Reference note",
      "utf8",
    );

    const executor = createTestSandbox(testApp());
    executor.configureSkills([
      {
        name: "demo-skill",
        description: "Demo skill",
        skillPath: skillRoot,
      },
    ]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "readFile",
      input: {
        path: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      },
    });

    expect(response.result.details).toMatchObject({
      target: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      truncated: false,
      content: "Reference note",
      end_line: 1,
      path: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      start_line: 1,
      total_lines: 1,
    });
    expect(sandboxGetMock).not.toHaveBeenCalled();
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("falls through to sandbox when a virtual skill file is missing on the host", async () => {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-skill-read-missing-"),
    );
    const sandbox = makeSandbox("sbx_missing_virtual_skill_file");
    sandbox.fs.readFile.mockResolvedValueOnce("from sandbox");
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([
      {
        name: "demo-skill",
        description: "Demo skill",
        skillPath: skillRoot,
      },
    ]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "readFile",
      input: {
        path: `${sandboxSkillDir("demo-skill")}/references/missing.md`,
      },
    });

    expect(response.result.details).toMatchObject({
      target: `${sandboxSkillDir("demo-skill")}/references/missing.md`,
      truncated: false,
      content: "from sandbox",
      end_line: 1,
      path: `${sandboxSkillDir("demo-skill")}/references/missing.md`,
      start_line: 1,
      total_lines: 1,
    });
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
  });

  it("returns a readFile tool result when the sandbox path is missing", async () => {
    const sandbox = makeSandbox("sbx_missing_read_file");
    sandbox.fs.readFile.mockRejectedValueOnce(
      new Error("File not found: /vercel/sandbox/missing.ts"),
    );
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await expect(
      executor.execute<StructuredSandboxResult>({
        toolName: "readFile",
        input: { path: "missing.ts" },
      }),
    ).rejects.toThrow("File not found: missing.ts");
  });

  it("returns a structured failure when editFile targets a missing path", async () => {
    const sandbox = makeSandbox("sbx_missing_edit_file");
    sandbox.fs.readFile.mockRejectedValue(
      Object.assign(new Error("ENOENT: no such file or directory"), {
        code: "ENOENT",
      }),
    );
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await expect(
      executor.execute({
        toolName: "editFile",
        input: {
          path: "missing.ts",
          edits: [{ oldText: "a", newText: "b" }],
        },
      }),
    ).rejects.toThrow("File not found: missing.ts");
  });

  it("keeps non-lifecycle sandbox API failures as readFile errors", async () => {
    const sandbox = makeSandbox("sbx_read_file_api_error");
    sandbox.fs.readFile.mockRejectedValueOnce(
      createApiError(
        500,
        "Internal Server Error",
        "sandbox_api_error",
        "Sandbox API failed",
      ),
    );
    sandboxCreateMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    await expect(
      executor.execute({
        toolName: "readFile",
        input: {
          path: "missing.ts",
        },
      }),
    ).rejects.toThrow("Status code 500 is not ok");
  });

  it("reads virtual skill files from sandbox when a sandbox id hint exists", async () => {
    const skillRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-skill-read-hinted-"),
    );
    await fs.mkdir(path.join(skillRoot, "references"));
    await fs.writeFile(
      path.join(skillRoot, "references", "note.md"),
      "Host note",
      "utf8",
    );
    const sandbox = makeSandbox("sbx_existing");
    sandbox.fs.readFile.mockResolvedValueOnce("Sandbox note");
    sandboxGetMock.mockResolvedValue(sandbox);

    const executor = createTestSandbox(testApp(), {
      sandboxId: "sbx_existing",
    });
    executor.configureSkills([
      {
        name: "demo-skill",
        description: "Demo skill",
        skillPath: skillRoot,
      },
    ]);

    const response = await executor.execute<StructuredSandboxResult>({
      toolName: "readFile",
      input: {
        path: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      },
    });

    expect(response.result.details).toMatchObject({
      target: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      truncated: false,
      content: "Sandbox note",
      end_line: 1,
      path: `${sandboxSkillDir("demo-skill")}/references/note.md`,
      start_line: 1,
      total_lines: 1,
    });
    expect(sandboxGetMock).toHaveBeenCalledWith({
      name: "sbx_existing",
      resume: true,
      fetch: expect.any(Function),
    });
  });

  it("creates fresh sandboxes from dependency snapshots when available", async () => {
    const app = await useSandboxConfig({ vcpus: 4 });
    const snapshotSandbox = makeSandbox("sbx_snapshot");
    await storeBaseSnapshot(app, "snap_123");
    sandboxCreateMock.mockResolvedValue(snapshotSandbox);

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    const sandbox = await executor.createSandbox();

    await expectWorkspaceToDelegate(sandbox, snapshotSandbox);
    expect(sandboxCreateMock).toHaveBeenCalledWith({
      timeout: 1000 * 60 * 30,
      source: {
        type: "snapshot",
        snapshotId: "snap_123",
      },
      resources: { vcpus: 4 },
      fetch: expect.any(Function),
    });
  });

  it("rebuilds snapshot when cached snapshot is missing", async () => {
    const buildSandbox = makeSandbox("sbx_build");
    buildSandbox.snapshot.mockResolvedValueOnce({ snapshotId: "snap_rebuilt" });
    const rebuiltSandbox = makeSandbox("sbx_rebuilt");
    await storeBaseSnapshot(testApp(), "snap_missing");
    const missingError = new Error("snapshot not found");
    sandboxCreateMock
      .mockRejectedValueOnce(missingError)
      .mockResolvedValueOnce(buildSandbox)
      .mockResolvedValueOnce(rebuiltSandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    const sandbox = await executor.createSandbox();

    await expectWorkspaceToDelegate(sandbox, rebuiltSandbox);
    expect(sandboxCreateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        image: "vercel/sandbox/node:24",
        timeout: 1000 * 60 * 30,
      }),
    );
    expect(buildSandbox.stop).toHaveBeenCalled();
    expect(sandboxCreateMock).toHaveBeenNthCalledWith(3, {
      timeout: 1000 * 60 * 30,
      source: {
        type: "snapshot",
        snapshotId: "snap_rebuilt",
      },
      fetch: expect.any(Function),
    });
  });

  it("starts a build when a Workspace has no ready snapshot", async () => {
    const queue = createInProcessQueue();
    const workspace = {
      id: "workspace-snapshot-not-ready",
      name: "snapshot-not-ready",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const runtime = createSandboxRuntime(
      { ...testApp(), queue },
      { workspace, skills: [], referenceFiles: [] },
    );

    await expect(runtime.acquire()).rejects.toSatisfy(
      isWorkspaceSnapshotNotReadyError,
    );

    expect(queue.pending().map((message) => message.payload)).toEqual([
      expect.objectContaining({ workspaceId: workspace.id }),
    ]);
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("returns a building tool result when a Workspace snapshot is not ready", async () => {
    const queue = createInProcessQueue();
    const workspace = {
      id: "workspace-sentry-docs",
      name: "sentry-docs",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const sandbox = createSandbox(
      { ...testApp(), queue },
      { workspace, skills: [], referenceFiles: [] },
    );

    await expect(
      sandbox.tools.execute({
        toolName: "bash",
        input: { command: "pwd" },
      }),
    ).resolves.toMatchObject({
      details: {
        status: "building",
        workspace: "sentry-docs",
        message:
          "The sentry-docs workspace is still preparing its sandbox. Wait for that preparation to finish, then try again.",
      },
    });

    expect(queue.pending().map((message) => message.payload)).toEqual([
      expect.objectContaining({ workspaceId: workspace.id }),
    ]);
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("returns a preparing message from host workspace helpers", async () => {
    const queue = createInProcessQueue();
    const workspace = {
      id: "workspace-sentry-docs-helpers",
      name: "sentry-docs",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const sandbox = createSandbox(
      { ...testApp(), queue },
      { workspace, skills: [], referenceFiles: [] },
    );

    await expect(
      sandbox.workspace.readFileToBuffer({ path: "/vercel/sandbox/README.md" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ToolInputError &&
        error.message.includes(
          "The sentry-docs workspace is still preparing its sandbox.",
        ) &&
        isWorkspaceSnapshotNotReadyError(error),
    );

    expect(queue.pending().map((message) => message.payload)).toEqual([
      expect.objectContaining({ workspaceId: workspace.id }),
    ]);
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("starts a new build when a Workspace snapshot is missing", async () => {
    const queue = createInProcessQueue();
    const workspace = await storeWorkspace(testApp(), {
      name: "missing-snapshot",
    });
    const profileHash = await storeWorkspaceSnapshot(
      testApp(),
      workspace,
      "snap_workspace_missing",
    );
    const missingError = new Error("Workspace snapshot not found");
    sandboxCreateMock.mockRejectedValueOnce(missingError);
    const runtime = createSandboxRuntime(
      { ...testApp(), queue },
      { workspace, skills: [], referenceFiles: [] },
    );

    await expect(runtime.acquire()).rejects.toSatisfy(
      isWorkspaceSnapshotNotReadyError,
    );

    // Only the boot of the missing snapshot ran. The build goes to the queue.
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: "snapshot", snapshotId: "snap_workspace_missing" },
      }),
    );
    expect(queue.pending().map((message) => message.payload)).toEqual([
      expect.objectContaining({ workspaceId: workspace.id, profileHash }),
    ]);
  });

  it("retries snapshot boot when Vercel reports snapshotting in progress", async () => {
    const snapshotSandbox = makeSandbox("sbx_snapshot_ready");
    await storeBaseSnapshot(testApp(), "snap_retry");
    const snapshottingError = createApiError(
      422,
      "Unprocessable Entity",
      "sandbox_snapshotting",
      "Sandbox is creating a snapshot and will be stopped shortly.",
    );
    sandboxCreateMock
      .mockRejectedValueOnce(snapshottingError)
      .mockResolvedValueOnce(snapshotSandbox);

    const executor = createTestSandbox(testApp());
    executor.configureSkills([]);

    const sandbox = await executor.createSandbox();

    await expectWorkspaceToDelegate(sandbox, snapshotSandbox);
    expect(sandboxCreateMock).toHaveBeenCalledTimes(2);
    expect(sandboxCreateMock).toHaveBeenNthCalledWith(1, {
      timeout: 1000 * 60 * 30,
      source: {
        type: "snapshot",
        snapshotId: "snap_retry",
      },
      fetch: expect.any(Function),
    });
    expect(sandboxCreateMock).toHaveBeenNthCalledWith(2, {
      timeout: 1000 * 60 * 30,
      source: {
        type: "snapshot",
        snapshotId: "snap_retry",
      },
      fetch: expect.any(Function),
    });
  });

  it("uses a fresh sandbox name when retrying snapshot boot with network policy", async () => {
    const snapshotSandbox = makeSandbox("sbx_snapshot_policy_ready");
    await storeBaseSnapshot(testApp(), "snap_policy_retry");
    const snapshottingError = createApiError(
      422,
      "Unprocessable Entity",
      "sandbox_snapshotting",
      "Sandbox is creating a snapshot and will be stopped shortly.",
    );
    sandboxCreateMock
      .mockRejectedValueOnce(snapshottingError)
      .mockResolvedValueOnce(snapshotSandbox);
    const createNetworkPolicy = vi.fn((sandboxId: string) => ({
      credentialEgress: {
        credentialToken: sandboxId,
        domains: ["api.example.com"],
      },
    }));

    const manager = createTestSandboxRuntime(testApp(), {
      createNetworkPolicy,
    });
    manager.configureSkills([]);

    await manager.createSandbox();

    const firstCreate = sandboxCreateMock.mock.calls[0]?.[0] as {
      name?: string;
      networkPolicy?: unknown;
    };
    const secondCreate = sandboxCreateMock.mock.calls[1]?.[0] as {
      name?: string;
      networkPolicy?: unknown;
    };
    expect(firstCreate.name).toMatch(/^junior-/);
    expect(secondCreate.name).toMatch(/^junior-/);
    expect(secondCreate.name).not.toBe(firstCreate.name);
    expect(createNetworkPolicy).toHaveBeenNthCalledWith(1, firstCreate.name);
    expect(createNetworkPolicy).toHaveBeenNthCalledWith(2, secondCreate.name);
    expect(createNetworkPolicy).toHaveBeenNthCalledWith(
      3,
      "sbx_snapshot_policy_ready_session",
      undefined,
    );
    expect(secondCreate.networkPolicy).toEqual({
      allow: {
        "*": [],
        "api.example.com": [
          {
            forwardURL: `https://junior.example.com/api/internal/sandbox-egress/${secondCreate.name}`,
          },
        ],
      },
    });
    expect(snapshotSandbox.update).toHaveBeenCalledWith(
      {
        networkPolicy: {
          allow: {
            "*": [],
            "api.example.com": [
              {
                forwardURL:
                  "https://junior.example.com/api/internal/sandbox-egress/sbx_snapshot_policy_ready_session",
              },
            ],
          },
        },
      },
      expect.anything(),
    );
  });

  it("wraps snapshot build failures as sandbox setup errors", async () => {
    // No snapshot is stored, so the sandbox builds one first.
    const app = createTestAppContext(sandboxAppInput());
    sandboxCreateMock.mockRejectedValueOnce(new Error("build failed"));

    const executor = createTestSandbox(app);
    executor.configureSkills([]);

    await expect(executor.createSandbox()).rejects.toThrow(
      "sandbox setup failed",
    );
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ image: "vercel/sandbox/node:24" }),
    );
  });
});
