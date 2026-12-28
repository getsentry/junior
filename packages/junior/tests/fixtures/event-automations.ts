import { type AppContext } from "@/app/context";
import { githubPlugin } from "@sentry/junior-github";
import { vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { turnBehavior } from "@/threads/kind-behavior";
import { createAutomationTool } from "@/automations/tools/create";
import { automationToolContext } from "@/automations/tool-access";
import { createSlackSource, type SlackActor } from "@sentry/junior-plugin-api";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { upsertIdentity } from "@/chat/identities/sql";
import { readActorIdentity } from "@/chat/identities/viewer";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { createTestApp } from "./test-app";

export const teamId = `TEVENT${Date.now()}`;
export async function useGitHubEvents(): Promise<AppContext> {
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
  const { context } = await createTestApp({
    plugins: defineJuniorPlugins([githubPlugin()]),
  });
  return context;
}

export function context(
  app: AppContext,
  userId = "U123",
  channelId = "C123",
  sourceVisibility: "private" | "public" = channelId.startsWith("C")
    ? "public"
    : "private",
  threadTs?: string,
  workspaceTeamId = teamId,
): ToolRuntimeContext<AppContext> {
  const destination = {
    platform: "slack" as const,
    teamId: workspaceTeamId,
    channelId,
  };
  const actor: SlackActor = {
    platform: "slack",
    teamId: workspaceTeamId,
    userId,
  };
  return {
    app: app,
    threadId: "test:event-annotations",
    actor,
    resolveActorIdentity: async () => {
      await upsertIdentity(app, app.sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: workspaceTeamId,
        providerSubjectId: userId,
      });
      return await readActorIdentity(app, actor);
    },
    destination,
    source: createSlackSource({
      teamId: destination.teamId,
      channelId: destination.channelId,
      ...(threadTs ? { threadTs } : undefined),
      visibility: sourceVisibility,
    }),
    userText: "Create a task for review feedback.",
    turnTools: turnBehavior({
      kind: "thread",
      hasParent: false,
      personInput: true,
    }).tools,
  } as ToolRuntimeContext<AppContext>;
}

export async function execute<TInput>(
  tool: {
    execute?: (input: TInput, options: { toolCallId?: string }) => unknown;
    prepareArguments?: (input: unknown) => TInput;
  },
  input: unknown,
  toolCallId = "event-automation-call",
) {
  if (!tool.execute) throw new Error("tool execute function missing");
  const prepared = tool.prepareArguments?.(input) ?? input;
  return await tool.execute(prepared as TInput, {
    toolCallId,
  });
}

export function changesRequestedEvent(eventKey: string) {
  return {
    eventKey,
    eventType: "pull_request.review.changes_requested",
    occurredAtMs: Date.now(),
    namespace: "github",
    identifier: "getsentry/junior#1174",
    trustedSummary: "A reviewer requested changes.",
    data: { repo: "getsentry/junior", pullRequest: 1174 },
  };
}

export async function createTask(
  app: AppContext,
  instruction: string,
  toolCallId?: string,
  events = ["pull_request.review.changes_requested"],
  taskContext = context(app),
  credentialMode?: "creator" | "system",
) {
  return (await execute(
    createAutomationTool(
      app,
      automationToolContext(taskContext),
      buildEventCatalog(app),
    ),
    {
      instruction,
      outcomes: [],
      credential_mode: credentialMode,
      trigger: {
        type: "event",
        namespace: "github",
        label: "GitHub PR getsentry/junior#1174",
        events,
        match: { repo: "getsentry/junior", pull_request: 1174 },
      },
    },
    toolCallId ?? instruction,
  )) as { automation: { id: string } };
}
