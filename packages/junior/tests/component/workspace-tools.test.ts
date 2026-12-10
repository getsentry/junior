import { turnBehavior } from "@/conversations/kind-behavior";
import {
  createLocalSource,
  createSlackSource,
  defineJuniorPlugin,
} from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import * as snapshotProfile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { setWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/store";
import { normalizeLocalConversationId } from "@/chat/local/conversation";
import {
  runLocalAgentTurn,
  type LocalAgentReply,
  type LocalToolResult,
} from "@/chat/local/runner";
import { listWatches } from "@/chat/events/store";
import { juniorWorkspaceRepos, juniorWorkspaces } from "@/db/schema";
import { createModelAgentRunner } from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { workspaceProviderNames } from "@/workspaces/tool-support";
import { createWorkspaceTool } from "@/workspaces/tools/create";
import { createDeleteWorkspaceTool } from "@/workspaces/tools/delete";
import { createSwitchWorkspaceTool } from "@/workspaces/tools/switch";
import { createUpdateWorkspaceTool } from "@/workspaces/tools/update";
import { listWorkspaceNamesByRepository } from "@/workspaces/store";
import { readStats } from "@/stats";
import { WORKSPACE_SNAPSHOT_JOB_QUEUE_TOPIC } from "@/chat/queue/topics";
import { createTestAppContext, useAppContext } from "../fixtures/app-context";
import { useInProcessQueue } from "../fixtures/in-process-queue";
import { useDatabase } from "../fixtures/sql";

useDatabase();

const baseApp = useAppContext();
const queue = useInProcessQueue();
// Each test's app sends its snapshot jobs to its own queue.
const testApp = () => ({ ...baseApp(), queue: queue() });

/** The Workspace snapshot jobs that the app sent. */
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
  it("runs Workspace tools through the real agent tool path", async () => {
    const pluginApp = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "github",
            displayName: "GitHub",
            description: "GitHub",
          },
          hooks: {
            async workspacePrepare() {},
          },
        }),
      ],
    });
    const builtApp = { ...pluginApp, queue: queue() };
    const now = new Date("2026-08-13T12:00:00.000Z");
    const workspace = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: null,
      repos: [
        {
          provider: "github",
          repo: "getsentry/sentry",
        },
      ],
    };
    const db = builtApp.sql.db();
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
    await expect(
      listWorkspaceNamesByRepository(db, {
        provider: "github",
        repo: "getsentry/sentry",
      }),
    ).resolves.toEqual(["sentry"]);
    await expect(
      listWorkspaceNamesByRepository(db, {
        provider: "GitHub",
        repo: "GetSentry/Sentry",
      }),
    ).resolves.toEqual(["sentry"]);
    const conversationId = normalizeLocalConversationId({
      alias: "workspace-tools",
      cwd: "/tmp/local-agent-workspace-tools",
    });
    expect(conversationId).toBeDefined();
    const providers = workspaceProviderNames(builtApp)!;
    const createTool = createWorkspaceTool(builtApp, providers);
    const updateTool = createUpdateWorkspaceTool(builtApp, providers);
    const deleteTool = createDeleteWorkspaceTool(builtApp);
    expect(createTool.description).toContain("`github`");
    expect(updateTool.description).toContain("`github`");
    const createInput = createTool.prepareArguments!({
      name: "relay",
      setup_script: "cargo fetch",
      vcpus: 8,
      repos: [
        {
          provider: "github",
          repo: "getsentry/relay",
        },
      ],
    });
    const updateInput = updateTool.prepareArguments!({
      id: workspace.id,
      name: "sentry-web",
      setup_script: "pnpm install",
      repos: [
        {
          provider: "github",
          repo: "getsentry/sentry",
        },
      ],
    });

    expect(createTool.approvalMode).toBe("review");
    expect(createTool.describeProposal?.(createInput)).toBe(
      "Create Workspace relay (1 repository; includes a setup script; 8 vCPUs).",
    );
    expect(updateTool.approvalMode).toBe("review");
    expect(updateTool.describeProposal?.(updateInput)).toBe(
      "Replace Workspace sentry-web (1 repository; includes a setup script).",
    );
    expect(deleteTool.approvalMode).toBe("review");
    expect(deleteTool.describeProposal?.({ id: workspace.id })).toBe(
      `Delete Workspace ${workspace.id}.`,
    );
    expect(
      createTool.prepareArguments!({
        name: "relay",
        setup_script: null,
        vcpus: null,
        repos: [
          {
            provider: "github",
            repo: "getsentry/relay",
          },
        ],
      }),
    ).toEqual({
      name: "relay",
      repos: [
        {
          provider: "github",
          repo: "getsentry/relay",
        },
      ],
    });
    expect(
      createTool.describeProposal?.(
        createTool.prepareArguments!({
          name: "relay",
          setup_script: null,
          repos: [
            {
              provider: "github",
              repo: "getsentry/relay",
            },
          ],
        }),
      ),
    ).toBe("Create Workspace relay (1 repository).");
    expect(() =>
      createTool.prepareArguments!({
        name: "broken",
        repos: [
          {
            provider: "missing",
            repo: "getsentry/relay",
          },
        ],
      }),
    ).toThrow(/Invalid tool arguments/);
    expect(() =>
      updateTool.prepareArguments!({
        id: workspace.id,
        name: "sentry-web",
        repos: [
          {
            provider: "github",
            repo: "getsentry/sentry",
          },
        ],
        extra: true,
      }),
    ).toThrow(/Invalid tool arguments/);
    await expect(
      createTool.execute!(createInput, { toolCallId: "create-workspace" }),
    ).resolves.toMatchObject({ workspace: { name: "relay" } });
    await expect(
      createTool.execute!(createInput, {
        toolCallId: "create-workspace-again",
      }),
    ).rejects.toMatchObject({
      name: "ToolInputError",
      reason: "workspace_name_exists",
    });
    await expect(
      updateTool.execute!(updateInput, { toolCallId: "update-workspace" }),
    ).resolves.toMatchObject({ workspace: { name: "sentry-web" } });

    const delivered: LocalAgentReply[] = [];
    const results: LocalToolResult[] = [];
    let firstRequestText = "";

    await runLocalAgentTurn(
      {
        conversationId: conversationId!,
        message: "List the available Workspaces.",
      },
      {
        app: builtApp,
        agentRunner: createModelAgentRunner(
          builtApp,
          createModelStream([
            {
              type: "toolCall",
              name: "listWorkspaces",
              arguments: {},
              onRequest: (context) => {
                firstRequestText = JSON.stringify(context.messages);
              },
            },
            {
              type: "toolCall",
              name: "switchWorkspace",
              arguments: { name: "missing" },
            },
            { type: "text", text: "The missing Workspace was not found." },
          ]),
        ),
        deliverReply: async (reply) => {
          delivered.push(reply);
        },
        onToolResult: async (result) => {
          results.push(result);
        },
      },
    );

    expect(results).toEqual([
      expect.objectContaining({
        ok: true,
        toolCallId: expect.any(String),
        toolName: "listWorkspaces",
        params: {},
        result: {
          active_workspace_id: null,
          workspaces: [
            {
              id: expect.any(String),
              name: "relay",
              setup_script: "cargo fetch",
              vcpus: 8,
              repos: [
                {
                  provider: "github",
                  repo: "getsentry/relay",
                  checkout_path: "repos/relay",
                },
              ],
            },
            {
              id: workspace.id,
              name: "sentry-web",
              setup_script: "pnpm install",
              vcpus: null,
              repos: [
                {
                  provider: "github",
                  repo: "getsentry/sentry",
                  checkout_path: "repos/sentry",
                },
              ],
            },
          ],
        },
      }),
      expect.objectContaining({
        error:
          "Workspace not found: missing. Use listWorkspaces to find its name.",
        ok: false,
        toolCallId: expect.any(String),
        toolName: "switchWorkspace",
        params: { name: "missing" },
      }),
    ]);
    expect(delivered).toEqual([
      { text: "The missing Workspace was not found." },
    ]);
    // The context message names each Workspace and its repositories, so the
    // agent can switch without a rejected clone or a listWorkspaces call.
    expect(firstRequestText).toContain("<workspaces>");
    expect(firstRequestText).toContain("- relay: getsentry/relay");
    expect(firstRequestText).toContain("- sentry-web: getsentry/sentry");
    await expect(
      deleteTool.execute!(
        { id: workspace.id },
        { toolCallId: "delete-workspace" },
      ),
    ).resolves.toEqual({ deleted: true });
  });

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
        conversationId: "local:test:workspace-stats",
        destination: {
          platform: "local",
          conversationId: "local:test:workspace-stats",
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
      const conversationId = "local:test:workspace-missing-snapshot";
      const context = {
        app: testApp(),
        conversationId,
        destination: { platform: "local", conversationId },
        source: createLocalSource(conversationId),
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
      await expect(listWatches(testApp(), { conversationId })).resolves.toEqual(
        [],
      );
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
    const conversationId = "local:test:workspace-retry-snapshot";
    const context = {
      app: testApp(),
      conversationId,
      destination: { platform: "local", conversationId },
      source: createLocalSource(conversationId),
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
    const conversationId = "slack:CWORKSPACE:1700000000.100000";
    // The queue records whether the Watch exists when the job is sent.
    let subscribedBeforeSend = false;
    const sent = queue();
    const app = {
      ...testApp(),
      queue: {
        ...sent,
        send: async (...args: Parameters<typeof sent.send>) => {
          subscribedBeforeSend =
            (await listWatches(testApp(), { conversationId })).length === 1;
          return await sent.send(...args);
        },
      },
    };
    const context = {
      app,
      conversationId,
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
      conversationId,
    });
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]).toMatchObject({
      namespace: "junior",
      resourceType: "workspace_snapshot",
      identifier: workspace.id,
      events: ["workspace_snapshot.ready", "workspace_snapshot.failed"],
      intent: `Continue the work that needed Workspace ${workspace.name}.`,
      guidance: {
        "workspace_snapshot.ready":
          "Call switchWorkspace again with the same Workspace name.",
      },
      switchesWorkspace: true,
    });
  });
});
