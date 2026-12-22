import { turnBehavior } from "@/threads/kind-behavior";
import {
  createLocalSource,
  createSlackSource,
} from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import * as snapshotProfile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { setWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/store";
import { listWatches } from "@/chat/events/store";
import { juniorWorkspaceRepos, juniorWorkspaces } from "@/db/schema";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createSwitchWorkspaceTool } from "@/workspaces/tools/switch";
import { readStats } from "@/stats";
import { WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC } from "@/chat/queue/topics";
import { useAppContext } from "../fixtures/app-context";
import { useInProcessQueue } from "../fixtures/in-process-queue";
import { useDatabase } from "../fixtures/sql";
import { withQueue } from "../fixtures/config";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
const testApp = () => withQueue(baseApp(), queue());

const sentSnapshotJobs = () =>
  queue()
    .pending(WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC)
    .map(({ payload }) => {
      const { workspaceId, profileHash } = payload as {
        workspaceId: string;
        profileHash: string;
      };
      return { workspaceId, profileHash };
    });

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

describe("Workspace tools", () => {
  it("records successful Workspace switches in daily stats", async () => {
    const ensureReady = vi
      .spyOn(
        await import("@/chat/sandbox/snapshot/job-runner"),
        "ensureWorkspaceSnapshotBuild",
      )
      .mockResolvedValue("ready");
    try {
      const now = new Date();
      const workspace = {
        id: "11111111-1111-4111-8111-111111111111",
        name: "sentry",
        setupScript: "",
        vcpus: null,
        snapshot: null,
        repos: [{ provider: "github", repo: "getsentry/sentry" }],
      };
      const db = testApp().sql.db();
      await db.insert(juniorWorkspaces).values({
        id: workspace.id,
        name: workspace.name,
        setupScript: workspace.setupScript,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(juniorWorkspaceRepos).values({
        workspaceId: workspace.id,
        ...workspace.repos[0]!,
      });
      const switchWorkspace = vi.fn().mockResolvedValue(undefined);
      const context = {
        app: testApp(),
        threadId: "local:test:workspace-stats",
        destination: {
          platform: "local",
          threadId: "local:test:workspace-stats",
        },
        source: createLocalSource("local:test:workspace-stats"),
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        workspace: {} as ToolRuntimeContext["workspace"],
        workspaces: {
          activeWorkspaceId: () => undefined,
          switch: switchWorkspace,
        },
        turnTools: rootTurnTools,
      } satisfies ToolRuntimeContext;

      const switchTool = createSwitchWorkspaceTool(testApp(), context);
      await expect(
        switchTool.execute!({ name: workspace.name }, {}),
      ).resolves.toMatchObject({
        workspace: { id: workspace.id },
        status: "ready",
      });

      expect(switchWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ id: workspace.id, name: workspace.name }),
        undefined,
      );
      const date = now.toISOString().slice(0, 10);
      await expect(readStats(testApp(), date, date)).resolves.toContainEqual({
        count: 1,
        date,
        metric: "workspace_switch",
        name: workspace.id,
        namespace: "junior",
      });
    } finally {
      ensureReady.mockRestore();
    }
  });

  it("stops the watch when a replacement snapshot job cannot start", async () => {
    const enqueueError = new Error("Queue unavailable");
    const ensureSnapshot = vi
      .spyOn(
        await import("@/chat/sandbox/snapshot/job-runner"),
        "ensureWorkspaceSnapshotBuild",
      )
      .mockResolvedValueOnce("ready")
      .mockRejectedValueOnce(enqueueError);
    try {
      const now = new Date();
      const workspace = {
        id: "33333333-3333-4333-8333-333333333333",
        name: "sentry-missing-snapshot",
        setupScript: "devenv sync",
        vcpus: null,
        repos: [],
      };
      await testApp().sql.db().insert(juniorWorkspaces).values({
        id: workspace.id,
        name: workspace.name,
        setupScript: workspace.setupScript,
        createdAt: now,
        updatedAt: now,
      });
      const switchWorkspace = vi.fn(async () => {
        throw new Error("Sandbox setup failed", {
          cause: new WorkspaceSnapshotNotReadyError(workspace.name),
        });
      });
      const threadId = "local:test:workspace-missing-snapshot";
      const context = {
        app: testApp(),
        threadId,
        destination: { platform: "local", threadId },
        source: createLocalSource(threadId),
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        workspace: {} as ToolRuntimeContext["workspace"],
        workspaces: {
          activeWorkspaceId: () => undefined,
          switch: switchWorkspace,
        },
        turnTools: rootTurnTools,
      } satisfies ToolRuntimeContext;

      const switchTool = createSwitchWorkspaceTool(testApp(), context);
      await expect(
        switchTool.execute!({ name: workspace.name }, {}),
      ).rejects.toBe(enqueueError);
      expect(ensureSnapshot).toHaveBeenNthCalledWith(2, expect.anything(), {
        workspace: expect.objectContaining({ id: workspace.id }),
        sendAgain: true,
      });
      await expect(listWatches(testApp(), { threadId })).resolves.toEqual([]);
    } finally {
      ensureSnapshot.mockRestore();
    }
  });

  it("starts a new snapshot job when an earlier build is still open", async () => {
    const now = new Date();
    const workspace = {
      id: "44444444-4444-4444-8444-444444444444",
      name: "sentry-retry-snapshot",
      setupScript: "devenv sync",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    await testApp().sql.db().insert(juniorWorkspaces).values({
      id: workspace.id,
      name: workspace.name,
      setupScript: workspace.setupScript,
      createdAt: now,
      updatedAt: now,
    });
    const value = snapshotProfile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");
    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: "55555555-5555-4555-8555-555555555555",
        status: "building",
        phase: "created",
        profileHash: value.hash,
        startedAt: now,
        sandboxName: "open-builder",
        commandId: null,
        error: null,
      },
      { insertIfMissing: true },
    );
    const threadId = "local:test:workspace-retry-snapshot";
    const context = {
      app: testApp(),
      threadId,
      destination: { platform: "local", threadId },
      source: createLocalSource(threadId),
      egress: {
        async fetch() {
          return new Response("ok");
        },
      },
      workspace: {} as ToolRuntimeContext["workspace"],
      workspaces: {
        activeWorkspaceId: () => undefined,
        switch: vi.fn(),
      },
      turnTools: rootTurnTools,
    } satisfies ToolRuntimeContext;

    const switchTool = createSwitchWorkspaceTool(testApp(), context);
    await expect(
      switchTool.execute!({ name: workspace.name }, {}),
    ).resolves.toMatchObject({ status: "building" });
    expect(sentSnapshotJobs()).toEqual([
      { workspaceId: workspace.id, profileHash: value.hash },
    ]);
  });

  it("returns building status and enqueues a snapshot job when cold", async () => {
    const now = new Date();
    const workspace = {
      id: "22222222-2222-4222-8222-222222222222",
      name: "sentry-building",
      setupScript: "devenv sync",
      vcpus: null,
      snapshot: null,
      repos: [{ provider: "github", repo: "getsentry/sentry" }],
    };
    const db = testApp().sql.db();
    await db.insert(juniorWorkspaces).values({
      id: workspace.id,
      name: workspace.name,
      setupScript: workspace.setupScript,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(juniorWorkspaceRepos).values({
      workspaceId: workspace.id,
      ...workspace.repos[0]!,
    });
    const switchWorkspace = vi.fn();
    const threadId = "slack:CWORKSPACE:1700000000.100000";
    let subscribedBeforeSend = false;
    const sent = queue();
    const app = {
      ...testApp(),
      queue: {
        ...sent,
        send: async (...args: Parameters<typeof sent.send>) => {
          subscribedBeforeSend =
            (await listWatches(testApp(), { threadId })).length === 1;
          return await sent.send(...args);
        },
      },
    };
    const context = {
      app,
      threadId,
      destination: {
        platform: "slack",
        teamId: "TWORKSPACE",
        channelId: "CWORKSPACE",
      },
      source: createSlackSource({
        teamId: "TWORKSPACE",
        channelId: "CWORKSPACE",
        threadTs: "1700000000.100000",
        messageTs: "1700000000.100001",
        visibility: "public",
      }),
      egress: {
        async fetch() {
          return new Response("ok");
        },
      },
      workspace: {} as ToolRuntimeContext["workspace"],
      workspaces: {
        activeWorkspaceId: () => undefined,
        switch: switchWorkspace,
      },
      turnTools: rootTurnTools,
    } satisfies ToolRuntimeContext;

    const switchTool = createSwitchWorkspaceTool(app, context);
    await expect(
      switchTool.execute!({ name: workspace.name }, {}),
    ).resolves.toMatchObject({
      workspace: { id: workspace.id, name: workspace.name },
      status: "building",
      subscription: {
        id: expect.any(String),
        events: ["workspace_snapshot.ready", "workspace_snapshot.failed"],
      },
    });
    expect(switchWorkspace).not.toHaveBeenCalled();
    expect(subscribedBeforeSend).toBe(true);
    expect(sentSnapshotJobs()).toEqual([
      { workspaceId: workspace.id, profileHash: expect.any(String) },
    ]);
    const subscriptions = await listWatches(testApp(), {
      threadId,
    });
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]).toMatchObject({
      namespace: "junior",
      resourceType: "workspace_snapshot",
      identifier: workspace.id,
      events: ["workspace_snapshot.ready", "workspace_snapshot.failed"],
      intent: `Continue the work that needed Workspace ${workspace.name}.`,
      switchesWorkspace: true,
    });
  });
});
