import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import {
  logWarn,
  setSpanAttributes,
  withSpan,
  type LogContext,
  type SetSpanAttributes,
  type TracePropagationHeaders,
} from "@/chat/logging";
import { ensureDockerDaemon } from "@/chat/sandbox/guest-docker";
import {
  isAlreadyExistsError,
  wrapSandboxSetupError,
} from "@/chat/sandbox/errors";
import type { WorkspaceFinalize } from "@sentry/junior-plugin-api";
import { prepareWorkspaceSnapshot } from "@/chat/sandbox/prepare-workspace";
import { getSandboxResources } from "@/chat/sandbox/resources";
import { ensureWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/job-runner";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { hash as profileHash } from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { setSnapshotSpanAttributes } from "@/chat/sandbox/snapshot/span";
import {
  resolve as resolveSnapshot,
  type Snapshot,
} from "@/chat/sandbox/snapshot/resolve";
import { requireReadyWorkspaceSnapshot } from "@/chat/sandbox/snapshot/workspace";
import { syncSkillsToSandbox } from "@/chat/sandbox/skill-sync";
import {
  stopSession,
  type CreateSandboxSessionInput,
  type SandboxNetworkPolicy,
  type SandboxSession,
} from "@/chat/sandbox/workspace";
import { sleep } from "@/chat/sleep";
import type { SkillMetadata } from "@/chat/skills";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { Workspace } from "@/workspaces/types";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import {
  createToolExecutors,
  type SandboxToolExecutors,
} from "@/chat/sandbox/tool-executors";
const SNAPSHOT_BOOT_RETRY_COUNT = 3;
const SNAPSHOT_BOOT_RETRY_DELAY_MS = 1000;
const SANDBOX_NAME_PREFIX = "junior-";
const MAX_KEEPALIVE_INTERVAL_MS = 30_000;
const MIN_KEEPALIVE_INTERVAL_MS = 1_000;
// Vercel stops a session 24 hours after it starts. A Turn replaces an older
// session before work starts, so the cap does not stop a command mid-Turn.
const SESSION_ROTATE_AFTER_MS = 20 * 60 * 60 * 1000;

interface AcquiredSandbox {
  session: SandboxSession;
  /** Resumed or created by this acquisition, so preparation just used it. */
  fresh: boolean;
}

interface SandboxAcquisition {
  controller: AbortController;
  promise: Promise<AcquiredSandbox>;
  settled: boolean;
  waiters: number;
}

interface SandboxRuntime {
  sandboxRef(): SandboxRef | undefined;
  /**
   * Record the session of a sandbox tool call. True when it replaced the
   * session of the last tool call and that session's files are gone.
   */
  recordToolSession(tools: SandboxToolExecutors): Promise<boolean>;
  switchWorkspace(workspace: Workspace, signal?: AbortSignal): Promise<void>;
  acquire(signal?: AbortSignal): Promise<SandboxSession>;
  tools(signal?: AbortSignal): Promise<SandboxToolExecutors>;
  refreshNetworkPolicy(traceHeaders?: TracePropagationHeaders): Promise<void>;
  close(): void;
}

interface ActiveSandbox {
  session: SandboxSession;
  networkPolicyKey?: string | undefined;
}
interface SandboxCandidate extends ActiveSandbox {
  profileHash?: string | undefined;
  ref: SandboxRef;
  workspace?: Workspace | undefined;
}
interface SandboxRuntimeOptions {
  sandboxRef?: SandboxRef | undefined;
  /**
   * Replace a session near the provider's session cap before any work.
   * Only safe when no unsaved work depends on the current session.
   */
  rotateOldSession?: boolean | undefined;
  workspace?: Workspace | undefined;
  skills: SkillMetadata[];
  referenceFiles: string[];
  timeoutMs?: number | undefined;
  traceContext?: LogContext | undefined;
  commandEnv?: (() => Promise<Record<string, string>>) | undefined;
  createNetworkPolicy?:
    | ((
        egressId: string,
        traceHeaders?: TracePropagationHeaders,
      ) => SandboxNetworkPolicy | undefined)
    | undefined;
  onSandboxPrepare?:
    | ((sandbox: SandboxSession) => void | Promise<void>)
    | undefined;
  onWorkspacePrepare?:
    | ((
        sandbox: SandboxSession,
        workspace: Workspace,
        signal?: AbortSignal,
      ) => Promise<WorkspaceFinalize | void>)
    | undefined;
  onSandboxRefChanged?:
    | ((sandboxRef: SandboxRef) => void | Promise<void>)
    | undefined;
}

/** Own sandbox acquisition, preparation, and session-scoped tool caching. */
export function createSandboxRuntime(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "queue"
    | "sandboxProvider"
    | "sql"
    | "state"
  >,
  options: SandboxRuntimeOptions,
): SandboxRuntime {
  let activeSandbox: ActiveSandbox | null = null;
  let sandboxRef = options.sandboxRef;
  let reportedSandboxRef = options.sandboxRef;
  let toolSession = options.sandboxRef?.toolSession;
  const availableSkills = [...options.skills];
  const availableReferenceFiles = [...options.referenceFiles];
  let acquiringSandbox: SandboxAcquisition | undefined;
  let keepAliveTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const timeoutMs = options.timeoutMs ?? 1000 * 60 * 30;
  const traceContext = options.traceContext ?? {};
  let activeWorkspace = options.workspace;
  // Prefer the hash stored on the current sandbox over a newly computed one.
  let dependencyProfileHash =
    options.sandboxRef?.profileHash ??
    profileHash(app, SANDBOX_RUNTIME, activeWorkspace);
  const resolveCommandEnv = options.commandEnv ?? (async () => ({}));

  const withSandboxSpan = <T>(
    name: string,
    op: string,
    attributes: Record<string, unknown>,
    callback: (setSpanAttributes: SetSpanAttributes) => Promise<T>,
  ): Promise<T> => withSpan(name, op, traceContext, callback, attributes);

  /** Drop unavailable live state; keep the durable hint for reacquire. */
  const invalidateSession = (sessionId?: string): void => {
    if (sessionId && activeSandbox?.session.sessionId !== sessionId) return;
    activeSandbox = null;
    if (keepAliveTimer) {
      clearTimeout(keepAliveTimer);
      keepAliveTimer = undefined;
    }
  };

  const createSession = (
    input: Omit<CreateSandboxSessionInput, "onUnavailable">,
  ): Promise<SandboxSession> =>
    app.sandboxProvider.createSession({
      ...input,
      onUnavailable: invalidateSession,
    });

  const createSandboxName = (): string =>
    `${SANDBOX_NAME_PREFIX}${randomUUID()}`;

  // Build once before boot so the provider applies the policy at create, and
  // missing egress config fails before sandbox work. The final credential token
  // is rebound to the provider session id after creation.
  const preflightNetworkPolicy = (
    sandboxName: string,
  ): SandboxNetworkPolicy | undefined =>
    options.createNetworkPolicy?.(sandboxName);

  const persistSandboxRef = async (
    ref: SandboxRef,
    // Null clears it.
    nextToolSession: SandboxRef["toolSession"] | null = toolSession,
  ): Promise<void> => {
    const { id, profileHash: hash, workspaceId } = ref;
    const nextRef: SandboxRef = {
      id,
      ...(hash ? { profileHash: hash } : undefined),
      ...(workspaceId ? { workspaceId } : undefined),
      ...(nextToolSession ? { toolSession: nextToolSession } : undefined),
    };
    if (
      reportedSandboxRef?.id === nextRef.id &&
      reportedSandboxRef.profileHash === nextRef.profileHash &&
      reportedSandboxRef.workspaceId === nextRef.workspaceId &&
      reportedSandboxRef.toolSession?.sessionId ===
        nextRef.toolSession?.sessionId
    ) {
      sandboxRef = nextRef;
      toolSession = nextToolSession ?? undefined;
      return;
    }
    await options.onSandboxRefChanged?.(nextRef);
    sandboxRef = nextRef;
    reportedSandboxRef = nextRef;
    toolSession = nextToolSession ?? undefined;
  };

  const sandboxReference = (
    session: SandboxSession,
    workspace: Workspace | undefined,
    hash: string | undefined,
  ): SandboxRef => ({
    id: session.sandboxId,
    ...(hash ? { profileHash: hash } : undefined),
    ...(workspace?.id ? { workspaceId: workspace.id } : undefined),
  });

  const rememberSandbox = (
    nextSandbox: SandboxSession,
    networkPolicyKey?: string,
  ): SandboxSession => {
    activeSandbox = { session: nextSandbox, networkPolicyKey };
    return nextSandbox;
  };

  const failSetup = (error: unknown): never => {
    throw wrapSandboxSetupError(error);
  };

  // Each acquisition step takes the acquisition signal, so an abandoned
  // acquisition stops its sandbox calls and kills its commands.
  const syncSkills = async (
    targetSandbox: SandboxSession,
    signal?: AbortSignal,
  ): Promise<void> => {
    await syncSkillsToSandbox({
      sandbox: targetSandbox,
      skills: availableSkills,
      referenceFiles: availableReferenceFiles,
      signal,
      withSpan: withSandboxSpan,
    });
  };

  // Snapshots ship Docker clients; the daemon is per-boot and must start here.
  const ensureDocker = async (
    targetSandbox: SandboxSession,
    signal?: AbortSignal,
  ): Promise<void> =>
    await withSandboxSpan(
      "sandbox.docker.ensure",
      "sandbox.docker.ensure",
      {},
      async () => await ensureDockerDaemon(targetSandbox, signal),
    );

  const prepareSandbox = async (
    targetSandbox: SandboxSession,
    signal?: AbortSignal,
  ): Promise<void> => {
    await syncSkills(targetSandbox, signal);
    await ensureDocker(targetSandbox, signal);
    // Plugin hooks take no signal.
    signal?.throwIfAborted();
    await options.onSandboxPrepare?.(targetSandbox);
  };

  const applyNetworkPolicy = async (
    targetSandbox: SandboxSession,
    traceHeaders?: TracePropagationHeaders,
    signal?: AbortSignal,
  ): Promise<string | undefined> => {
    const networkPolicy = options.createNetworkPolicy?.(
      targetSandbox.sessionId,
      traceHeaders,
    );
    if (!networkPolicy) {
      return undefined;
    }
    const networkPolicyKey = JSON.stringify(networkPolicy);
    const active =
      activeSandbox?.session === targetSandbox ? activeSandbox : undefined;
    if (active?.networkPolicyKey === networkPolicyKey) {
      return networkPolicyKey;
    }

    await withSandboxSpan(
      "sandbox.network_policy.update",
      "sandbox.update",
      {
        "app.sandbox.reused": true,
        "app.sandbox.source": "id_hint",
      },
      async () => {
        await targetSandbox.update({ networkPolicy }, { signal });
      },
    );
    if (active) {
      active.networkPolicyKey = networkPolicyKey;
    }
    return networkPolicyKey;
  };

  const probeSession = async (targetSandbox: SandboxSession): Promise<void> => {
    await withSandboxSpan(
      "sandbox.reuse_probe",
      "sandbox.acquire.probe",
      {
        "app.sandbox.reused": true,
        "app.sandbox.source": "memory",
      },
      async () => {
        try {
          await targetSandbox.mkDir(SANDBOX_WORKSPACE_ROOT);
        } catch (error) {
          if (!isAlreadyExistsError(error)) {
            throw error;
          }
        }
      },
    );
  };

  /** Tell a command killed by a session stop from one that exited by signal. */
  const throwIfSessionStopped = async (
    targetSandbox: SandboxSession,
  ): Promise<void> => {
    try {
      await probeSession(targetSandbox);
    } catch (error) {
      // Only a stopped session changes the result. Any other probe failure
      // proves nothing about the command, so its own exit stands.
      if (app.sandboxProvider.errors.isUnavailable(error)) throw error;
    }
  };

  const createSandboxFromSnapshot = async (
    snapshotId: string,
    initialSandboxName: string,
    workspace: Workspace | undefined,
    signal?: AbortSignal,
  ): Promise<SandboxSession> => {
    const resources = getSandboxResources(app, workspace);
    for (let attempt = 0; attempt < SNAPSHOT_BOOT_RETRY_COUNT; attempt += 1) {
      signal?.throwIfAborted();
      const sandboxName =
        attempt === 0 ? initialSandboxName : createSandboxName();
      const networkPolicy = preflightNetworkPolicy(sandboxName);
      try {
        // oxlint-disable-next-line no-await-in-loop -- Boot again only after the try before fails.
        return await createSession({
          timeoutMs,
          ...(networkPolicy
            ? { name: sandboxName, persistent: false, networkPolicy }
            : undefined),
          snapshotId,
          ...(resources ? { resources } : undefined),
          scopeSignal: signal,
        });
      } catch (error) {
        if (
          !app.sandboxProvider.errors.isSnapshotting(error) ||
          attempt === SNAPSHOT_BOOT_RETRY_COUNT - 1
        ) {
          throw error;
        }
        // oxlint-disable-next-line no-await-in-loop -- Wait before the next boot try.
        await sleep(SNAPSHOT_BOOT_RETRY_DELAY_MS, signal);
      }
    }

    throw new Error(`Failed to boot sandbox from snapshot ${snapshotId}`);
  };

  const requireWorkspaceSnapshot = async (params: {
    workspace: Workspace;
    runtime: string;
    staleSnapshotId?: string;
  }): Promise<Snapshot> => {
    try {
      return await requireReadyWorkspaceSnapshot(app, params);
    } catch (error) {
      if (!isWorkspaceSnapshotNotReadyError(error)) throw error;
      await ensureWorkspaceSnapshotBuild(app, { workspace: params.workspace });
      throw error;
    }
  };

  const createSandboxFromResolvedSnapshot = async (params: {
    runtime: string;
    snapshot: Snapshot;
    sandboxName: string;
    signal?: AbortSignal | undefined;
    workspace?: Workspace | undefined;
    prepareWorkspace?: ((sandbox: SandboxSession) => Promise<void>) | undefined;
  }): Promise<{ session: SandboxSession; snapshot: Snapshot }> => {
    const { runtime, snapshot, sandboxName, signal } = params;
    signal?.throwIfAborted();
    if (!snapshot.snapshotId) {
      const networkPolicy = preflightNetworkPolicy(sandboxName);
      const resources = getSandboxResources(app, params.workspace);
      const session = await createSession({
        timeoutMs,
        runtime,
        ...(networkPolicy
          ? { name: sandboxName, persistent: false, networkPolicy }
          : undefined),
        ...(resources ? { resources } : undefined),
        scopeSignal: signal,
      });
      return { session, snapshot };
    }

    try {
      const session = await createSandboxFromSnapshot(
        snapshot.snapshotId,
        sandboxName,
        params.workspace,
        signal,
      );
      return { session, snapshot };
    } catch (error) {
      if (!app.sandboxProvider.errors.isSnapshotMissing(error)) throw error;
      setSpanAttributes({ "app.sandbox.snapshot.rebuild_after_missing": true });
      let rebuilt: Snapshot;
      if (params.workspace) {
        rebuilt = await requireWorkspaceSnapshot({
          workspace: params.workspace,
          runtime,
          staleSnapshotId: snapshot.snapshotId,
        });
      } else {
        rebuilt = await resolveSnapshot(app, {
          runtime,
          timeoutMs,
          forceRebuild: true,
          staleSnapshotId: snapshot.snapshotId,
          signal,
          prepareWorkspace: params.prepareWorkspace,
        });
      }
      if (!rebuilt.snapshotId) throw error;
      signal?.throwIfAborted();
      const session = await createSandboxFromSnapshot(
        rebuilt.snapshotId,
        sandboxName,
        params.workspace,
        signal,
      );
      return { session, snapshot: rebuilt };
    }
  };

  const createSandboxCandidate = async (
    workspace: Workspace | undefined,
    hash: string | undefined,
    signal?: AbortSignal,
  ): Promise<SandboxCandidate> => {
    const runtime = SANDBOX_RUNTIME;
    const sandboxName = createSandboxName();
    const prepareWorkspace = workspace
      ? async (sandbox: SandboxSession) =>
          await prepareWorkspaceSnapshot({
            sandbox,
            workspace,
            signal,
            applyNetworkPolicy,
            prepareRepositories: options.onWorkspacePrepare,
            removeCredentialRoute: Boolean(options.createNetworkPolicy),
          })
      : undefined;

    let createdSandbox: SandboxSession;
    try {
      createdSandbox = await withSandboxSpan(
        "sandbox.create",
        "sandbox.create",
        {
          "app.sandbox.reused": false,
          "app.sandbox.timeout_ms": timeoutMs,
          "app.sandbox.runtime": runtime,
        },
        async () => {
          const snapshot = workspace
            ? await requireWorkspaceSnapshot({ workspace, runtime })
            : await resolveSnapshot(app, {
                runtime,
                timeoutMs,
                signal,
                prepareWorkspace,
              });
          signal?.throwIfAborted();
          setSnapshotSpanAttributes(snapshot);
          const created = await createSandboxFromResolvedSnapshot({
            runtime,
            snapshot,
            sandboxName,
            signal,
            workspace,
            prepareWorkspace,
          });
          return created.session;
        },
      );
    } catch (error) {
      return failSetup(error);
    }

    const ref = sandboxReference(createdSandbox, workspace, hash);
    if (!workspace) {
      try {
        await persistSandboxRef(ref);
      } catch (error) {
        await stopSession(createdSandbox);
        throw error;
      }
    }

    let networkPolicyKey: string | undefined;
    try {
      networkPolicyKey = await applyNetworkPolicy(
        createdSandbox,
        undefined,
        signal,
      );
      if (workspace) {
        const finalize = await options.onWorkspacePrepare?.(
          createdSandbox,
          workspace,
          signal,
        );
        if (options.createNetworkPolicy) {
          await createdSandbox.update({ networkPolicy: "allow-all" });
          networkPolicyKey = undefined;
        }
        await finalize?.();
      }
      await prepareSandbox(createdSandbox, signal);
    } catch (error) {
      // A Workspace candidate has no durable owner until preparation succeeds.
      if (workspace) await stopSession(createdSandbox);
      // A stop by the caller is not a setup failure.
      signal?.throwIfAborted();
      return failSetup(error);
    }

    return {
      session: createdSandbox,
      networkPolicyKey,
      profileHash: hash,
      ref,
      workspace,
    };
  };

  const createFreshSandbox = async (
    signal?: AbortSignal,
  ): Promise<SandboxSession> => {
    const nextProfileHash = profileHash(app, SANDBOX_RUNTIME, activeWorkspace);
    const candidate = await createSandboxCandidate(
      activeWorkspace,
      nextProfileHash,
      signal,
    );
    try {
      await persistSandboxRef(candidate.ref);
      dependencyProfileHash = candidate.profileHash ?? nextProfileHash;
      return rememberSandbox(candidate.session, candidate.networkPolicyKey);
    } catch (error) {
      await stopSession(candidate.session);
      throw error;
    }
  };

  const tryReuseCachedSandbox = (): SandboxSession | null =>
    activeSandbox?.session ?? null;

  const tryRestoreHintedSandbox = async (
    signal?: AbortSignal,
  ): Promise<SandboxSession | null> => {
    const ref = sandboxRef;
    if (!ref) {
      return null;
    }

    const getHintedSandbox = () =>
      withSandboxSpan(
        "sandbox.get",
        "sandbox.get",
        {
          "app.sandbox.reused": true,
          "app.sandbox.source": "id_hint",
        },
        async () =>
          await app.sandboxProvider.getSession({
            name: ref.id,
            onUnavailable: invalidateSession,
            scopeSignal: signal,
          }),
      );
    let hintedSandbox: SandboxSession | null = null;
    try {
      hintedSandbox = await getHintedSandbox();
      if (
        options.rotateOldSession &&
        Date.now() - hintedSandbox.startedAtMs > SESSION_ROTATE_AFTER_MS
      ) {
        const oldSessionId = hintedSandbox.sessionId;
        await stopSession(hintedSandbox);
        hintedSandbox = await getHintedSandbox();
        // The same session id means the stop did not take. Keep the session:
        // the replaced-sandbox notice still covers a later kill by the cap.
        if (hintedSandbox.sessionId === oldSessionId) {
          logWarn("sandbox.session.rotation.failed", {
            "app.sandbox.session.age_ms":
              Date.now() - hintedSandbox.startedAtMs,
          });
        }
      }
    } catch (error) {
      if (app.sandboxProvider.errors.isMissing(error)) {
        sandboxRef = undefined;
        return null;
      }
      if (app.sandboxProvider.errors.isUnavailable(error)) {
        invalidateSession();
        throw error;
      }
      throw new Error("sandbox restore failed", { cause: error });
    }

    try {
      // Wait for every step so none keeps running on a sandbox we give up on.
      const steps = await Promise.allSettled([
        applyNetworkPolicy(hintedSandbox, undefined, signal),
        syncSkills(hintedSandbox, signal),
        ensureDocker(hintedSandbox, signal),
      ]);
      signal?.throwIfAborted();
      const failures = steps.flatMap((step) =>
        step.status === "rejected" ? [step.reason as unknown] : [],
      );
      if (failures.length > 0) {
        throw (
          failures.find((error) =>
            app.sandboxProvider.errors.isUnavailable(error),
          ) ?? failures[0]
        );
      }
      const [policy] = steps;
      const networkPolicyKey =
        policy.status === "fulfilled" ? policy.value : undefined;
      // Plugin hooks may need egress, and the old policy holds an expired
      // credential token, so they start only after the new policy applies.
      await options.onSandboxPrepare?.(hintedSandbox);
      dependencyProfileHash = ref.profileHash ?? dependencyProfileHash;
      await persistSandboxRef({ ...ref, id: hintedSandbox.sandboxId });
      return rememberSandbox(hintedSandbox, networkPolicyKey);
    } catch (error) {
      // Keep the durable VM alive so a later reacquire can reuse it.
      if (app.sandboxProvider.errors.isUnavailable(error)) {
        throw error;
      }
      return failSetup(error);
    }
  };

  const acquireSandbox = async (
    signal?: AbortSignal,
  ): Promise<AcquiredSandbox> => {
    return await withSandboxSpan(
      "sandbox.acquire",
      "sandbox.acquire",
      {
        "app.sandbox.id_hint_present": Boolean(sandboxRef),
        "app.sandbox.timeout_ms": timeoutMs,
        "app.sandbox.runtime": SANDBOX_RUNTIME,
        "app.sandbox.skills_count": availableSkills.length,
      },
      async (setSpanAttributes) => {
        const cachedSandbox = tryReuseCachedSandbox();
        if (cachedSandbox) {
          setSpanAttributes({ "app.sandbox.acquire.outcome": "memory" });
          return { session: cachedSandbox, fresh: false };
        }

        signal?.throwIfAborted();
        // Reopen the current sandbox before starting a new one.
        const hintedSandbox = await tryRestoreHintedSandbox(signal);
        if (hintedSandbox) {
          setSpanAttributes({ "app.sandbox.acquire.outcome": "resumed" });
          return { session: hintedSandbox, fresh: true };
        }

        const createdSandbox = await createFreshSandbox(signal);
        setSpanAttributes({ "app.sandbox.acquire.outcome": "created" });
        return { session: createdSandbox, fresh: true };
      },
    );
  };

  const getOrAcquireSandbox = async (
    signal?: AbortSignal,
  ): Promise<AcquiredSandbox> => {
    for (;;) {
      signal?.throwIfAborted();
      let acquisition = acquiringSandbox;
      if (!acquisition) {
        const controller = new AbortController();
        const startedAcquisition: SandboxAcquisition = {
          controller,
          promise: acquireSandbox(signal ? controller.signal : undefined),
          settled: false,
          waiters: 0,
        };
        const markSettled = () => {
          startedAcquisition.settled = true;
          if (acquiringSandbox === startedAcquisition) {
            acquiringSandbox = undefined;
          }
        };
        void startedAcquisition.promise.then(markSettled, markSettled);
        acquiringSandbox = startedAcquisition;
        acquisition = startedAcquisition;
      }

      acquisition.waiters += 1;
      let removeAbortListener: (() => void) | undefined;
      try {
        if (!signal) {
          // oxlint-disable-next-line no-await-in-loop -- Start a new acquisition only after the shared one aborts.
          return await acquisition.promise;
        }
        const aborted = new Promise<never>((_resolve, reject) => {
          const onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
          removeAbortListener = () =>
            signal.removeEventListener("abort", onAbort);
        });
        // oxlint-disable-next-line no-await-in-loop -- Start a new acquisition only after the shared one aborts.
        return await Promise.race([acquisition.promise, aborted]);
      } catch (error) {
        signal?.throwIfAborted();
        if (!acquisition.controller.signal.aborted) {
          throw error;
        }
        if (acquiringSandbox === acquisition) {
          acquiringSandbox = undefined;
        }
      } finally {
        removeAbortListener?.();
        acquisition.waiters -= 1;
        if (acquisition.waiters === 0 && !acquisition.settled) {
          acquisition.controller.abort(signal?.reason);
        }
      }
    }
  };

  const extendKeepAlive = async (session: SandboxSession): Promise<void> => {
    const { keepAliveMs } = app.config.sandbox;
    if (keepAliveMs === 0) return;
    try {
      await withSandboxSpan(
        "sandbox.keepalive.extend",
        "sandbox.keepalive",
        { "app.sandbox.keepalive_ms": keepAliveMs },
        async () => {
          await session.keepRunningUntil(Date.now() + keepAliveMs);
        },
      );
    } catch (error) {
      if (app.sandboxProvider.errors.isUnavailable(error)) throw error;
      // Non-lifecycle keepalive failures are best effort.
    }
  };

  const startKeepAlive = (session: SandboxSession): void => {
    const { keepAliveMs } = app.config.sandbox;
    if (keepAliveMs === 0 || closed || keepAliveTimer) return;
    const intervalMs = Math.max(
      MIN_KEEPALIVE_INTERVAL_MS,
      Math.min(MAX_KEEPALIVE_INTERVAL_MS, Math.floor(keepAliveMs / 2)),
    );
    const schedule = (): void => {
      const tick = async (): Promise<void> => {
        keepAliveTimer = undefined;
        if (closed || activeSandbox?.session !== session) return;
        try {
          await extendKeepAlive(session);
        } catch {
          invalidateSession(session.sessionId);
          return;
        }
        if (closed || activeSandbox?.session !== session) return;
        schedule();
      };
      keepAliveTimer = setTimeout(() => void tick(), intervalMs);
      keepAliveTimer.unref?.();
    };
    schedule();
  };

  const ensureReadySandbox = async (
    signal?: AbortSignal,
  ): Promise<SandboxSession> => {
    const { session, fresh } = await getOrAcquireSandbox(signal);
    signal?.throwIfAborted();
    // Resume and create just ran preparation commands that write under the
    // workspace root. Only a cached session needs the probe to prove it is
    // still live.
    if (!fresh) {
      await probeSession(session);
      signal?.throwIfAborted();
    }
    await extendKeepAlive(session);
    startKeepAlive(session);
    return session;
  };

  return {
    sandboxRef() {
      return sandboxRef ? { ...sandboxRef } : undefined;
    },
    async recordToolSession(tools) {
      const previous = toolSession;
      if (!sandboxRef || previous?.sessionId === tools.sessionId) return false;
      // Set it before the write, so a parallel call on the same session
      // does not report the replacement again.
      toolSession = { sandboxId: tools.sandboxId, sessionId: tools.sessionId };
      try {
        await persistSandboxRef(sandboxRef);
      } catch (error) {
        toolSession = previous;
        throw error;
      }
      if (!previous) return false;
      return (
        previous.sandboxId !== tools.sandboxId ||
        !tools.keepsFilesAcrossSessions
      );
    },
    async switchWorkspace(workspace, signal) {
      signal?.throwIfAborted();
      const nextProfileHash = profileHash(app, SANDBOX_RUNTIME, workspace);
      // Same recipe is a no-op even when cold.
      if (
        activeWorkspace?.id === workspace.id &&
        dependencyProfileHash === nextProfileHash
      ) {
        return;
      }

      // Finish any normal acquisition before building a replacement. The
      // current Sandbox remains active while the candidate is prepared.
      if (acquiringSandbox) {
        await getOrAcquireSandbox(signal);
      }

      // The new sandbox outlives this call. Its requests follow the call
      // signal only until the switch is done.
      signal?.throwIfAborted();
      const switching = new AbortController();
      const stopSwitching = () => switching.abort(signal?.reason);
      signal?.addEventListener("abort", stopSwitching, { once: true });
      let candidate: SandboxCandidate | undefined;
      try {
        candidate = await createSandboxCandidate(
          workspace,
          nextProfileHash,
          switching.signal,
        );
        await probeSession(candidate.session);
        signal?.throwIfAborted();
        await extendKeepAlive(candidate.session);
        signal?.throwIfAborted();
        // The switch result already says that files do not carry over.
        await persistSandboxRef(candidate.ref, null);
      } catch (error) {
        await stopSession(candidate?.session);
        throw error;
      } finally {
        signal?.removeEventListener("abort", stopSwitching);
      }

      // Read the active Sandbox only now. Another switch or a normal
      // acquisition can replace it while the candidate is prepared, and the
      // Sandbox it replaced must stop too.
      const previous = activeSandbox;
      if (keepAliveTimer) {
        clearTimeout(keepAliveTimer);
        keepAliveTimer = undefined;
      }
      activeWorkspace = candidate.workspace;
      dependencyProfileHash = candidate.profileHash;
      activeSandbox = {
        session: candidate.session,
        networkPolicyKey: candidate.networkPolicyKey,
      };
      startKeepAlive(candidate.session);
      await stopSession(previous?.session);
    },
    async acquire(signal) {
      return (await getOrAcquireSandbox(signal)).session;
    },
    async tools(signal) {
      return createToolExecutors(await ensureReadySandbox(signal), {
        commandEnv: resolveCommandEnv,
        throwIfSessionStopped,
      });
    },
    async refreshNetworkPolicy(traceHeaders) {
      const active = activeSandbox;
      if (!active) {
        return;
      }
      await applyNetworkPolicy(active.session, traceHeaders);
    },
    close() {
      closed = true;
      if (keepAliveTimer) {
        clearTimeout(keepAliveTimer);
        keepAliveTimer = undefined;
      }
    },
  };
}
