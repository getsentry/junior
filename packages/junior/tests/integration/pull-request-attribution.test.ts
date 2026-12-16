import path from "node:path";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import {
  createEventSource,
  createSlackSource,
} from "@sentry/junior-plugin-api";
import { defineJuniorPlugins } from "@/app";
import { getDispatchThreadId } from "@/chat/agent-dispatch/store";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import type { AgentRun } from "@/chat/agent/types";
import { turnBehavior } from "@/threads/kind-behavior";
import { credentialContextForActor } from "@/chat/credentials/context";
import { juniorAutomationRuns, juniorAutomations } from "@/db/schema";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { upsertIdentity } from "@/chat/identities/sql";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { migratePluginSchemas } from "@/chat/plugins/migrations";
import { readActorIdentity, readIdentityById } from "@/chat/plugins/viewer";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { createAgentDispatchTestRecord } from "../fixtures/agent-dispatch";
import { createThreadWorkHarness } from "../fixtures/thread-work";
import {
  destination,
  prepareSlackParentThread,
  slackDestination,
  slackSpawnInput,
  slackParentThreadId,
} from "../fixtures/child-agents";
import { createTestApp } from "../fixtures/test-app";
import { automationDestinationId } from "@/automations/destination-id";

const person = slackSpawnInput.actor;
const checksFailedSource = createEventSource({
  eventKey: "check_run:1",
  eventType: "pull_request.checks.failed",
  identifier: "getsentry/junior#1591",
  namespace: "github",
});

function systemRun(threadId: string, turnId: string): AgentRun {
  return {
    actor: EVENT_SYSTEM_ACTOR,
    conversationId: threadId,
    credentialContext: credentialContextForActor(EVENT_SYSTEM_ACTOR),
    destination:
      threadId === slackParentThreadId ? slackDestination : destination,
    instruction: { text: "Checks failed." },
    source: checksFailedSource,
    turnId,
  };
}

async function prepare() {
  const { context: app } = await createTestApp({
    plugins: defineJuniorPlugins([githubPlugin()]),
  });
  await upsertIdentity(app, app.sql, {
    displayName: "Pat Requester",
    kind: "user",
    provider: "slack",
    providerSubjectId: person.userId,
    providerTenantId: person.teamId,
  });
  const { fixture } = await prepareSlackParentThread(app);
  await migratePluginSchemas(fixture.sql, [
    {
      dir: path.resolve(process.cwd(), "../junior-github/migrations"),
      pluginName: "github",
    },
  ]);
  await app.stores.conversations.recordActivity({
    actor: {
      platform: "slack",
      slackUserId: person.userId,
      teamId: person.teamId,
    },
    conversationId: slackParentThreadId,
    destination: slackDestination,
    nowMs: 2_000,
    source: "slack",
  });
  const runs: AgentRun[] = [];
  const harness = await createThreadWorkHarness(app, {
    run: async (run: AgentRun): Promise<never> => {
      runs.push(run);
      throw new Error("stop after reading the run");
    },
  });
  const { queue, state } = harness;
  const runOf = async (threadId: string) => {
    await harness.process(queue.takeMessageFor(threadId));
    return runs.at(-1)!;
  };
  const spawn = async (run: AgentRun, toolCallId: string, name?: string) =>
    await runOf(
      (
        await bindSpawnAgent(app, run, {
          maxAgentDepth: 3,
          queue,
          state,
        })!(
          { ...(name ? { name } : undefined), task: "Open a pull request." },
          { toolCallId },
        )
      ).childConversationId,
    );
  const message = async (run: AgentRun, to: string, toolCallId: string) => {
    const { conversationId } = await bindMessageAgent(app, run, {
      queue,
      state,
    })!({ text: "Fix the failing check.", to }, { toolCallId });
    return await runOf(conversationId);
  };

  const opened: Array<{ body: string }> = [];
  const createPullRequest = async (run: AgentRun, actorIdentityId?: string) =>
    await getPluginTools({
      app,
      actor: run.actor,
      conversationId: run.conversationId,
      destination: run.destination,
      egress: {
        fetch: async ({ request }) => {
          if (request.method === "POST" && request.url.endsWith("/pulls")) {
            opened.push(await request.json());
          }
          return Response.json(
            {
              html_url: "https://github.com/getsentry/junior/pull/1592",
              number: 1592,
            },
            { status: 201 },
          );
        },
      },
      resolveActorIdentity: async () =>
        actorIdentityId
          ? await readIdentityById(app, actorIdentityId)
          : await readActorIdentity(app, run.actor!),
      source: { kind: "parent_message" },
      turnTools: turnBehavior({
        kind: "task",
        hasParent: true,
        personInput: false,
      }).tools,
      workspace: {} as any,
    })["github_createPullRequest"]!.execute!(
      {
        base: "main",
        body: "Fix the check.",
        head: "fix/check",
        repo: "getsentry/junior",
        title: "fix: Check",
      },
      { toolCallId: `create-${run.conversationId}-${run.turnId}` },
    );
  return { app, createPullRequest, fixture, message, opened, spawn };
}

describe("pull request attribution", () => {
  it("names the root Actor when a system Turn gives a child agent work", async () => {
    const { createPullRequest, fixture, message, opened, spawn } =
      await prepare();
    try {
      const personRun: AgentRun = {
        actor: person,
        conversationId: slackParentThreadId,
        credentialContext: credentialContextForActor(person),
        destination: slackDestination,
        instruction: { text: "Fix the check." },
        source: createSlackSource({
          channelId: "C123",
          teamId: "T123",
          threadTs: "1712345.0001",
          visibility: "public",
        }),
        turnId: "person-turn",
      };
      await spawn(personRun, "call-spawn-person", "builder");
      const systemParent = systemRun(slackParentThreadId, "system-turn");
      const messaged = await message(systemParent, "builder", "call-fix");
      const spawned = await spawn(systemParent, "call-spawn-system");
      expect(spawned.actor).toEqual(EVENT_SYSTEM_ACTOR);

      await createPullRequest(messaged);
      await createPullRequest(spawned);
      expect(opened.map(({ body }) => body)).toEqual(
        Array(2).fill(expect.stringContaining("via **Pat Requester**.")),
      );

      const unnamed = {
        platform: "slack",
        teamId: "T123",
        userId: "U999",
      } as const;
      await expect(
        createPullRequest({
          ...personRun,
          actor: unnamed,
          credentialContext: credentialContextForActor(unnamed),
          turnId: "unnamed-turn",
        }),
      ).rejects.toThrow("Ask them to link their GitHub account");
      expect(opened).toHaveLength(2);
    } finally {
      await fixture.close();
    }
  });

  it("names the verified person whose Event started a system Turn", async () => {
    const { app, createPullRequest, fixture, opened } = await prepare();
    try {
      await seedLinkedPerson(app, {
        email: "reviewer@example.com",
        linked: {
          handle: "reviewer-gh",
          provider: "github",
          subjectId: "2002",
        },
        slackUserId: "U456",
      });
      const reviewer = await resolveActorIdentityId(app, app.sql, {
        platform: "slack",
        teamId: "T123",
        userId: "U456",
      });

      await createPullRequest(
        systemRun(slackParentThreadId, "review-turn"),
        reviewer,
      );
      expect(opened.map(({ body }) => body)).toEqual([
        expect.stringContaining("via @reviewer-gh."),
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("names the Automation run of the root", async () => {
    const {
      createPullRequest,
      fixture,
      opened,
      spawn,
      app: appContext,
    } = await prepare();
    try {
      const dispatch = await createAgentDispatchTestRecord(
        appContext,
        "automation-children",
        undefined,
        {
          kind: "scheduled_automation",
          automationId: "sched_1",
          automationRunId: "run_1",
        },
      );
      const threadId = getDispatchThreadId(dispatch);
      await appContext.stores.conversations.recordActivity({
        conversationId: threadId,
        destination,
        nowMs: 1_000,
        source: "scheduler",
      });
      const creator = await upsertIdentity(appContext, appContext.sql, {
        kind: "user",
        provider: "slack",
        providerSubjectId: "U1",
        providerTenantId: "T123",
      });
      await appContext.sql
        .db()
        .insert(juniorAutomations)
        .values({
          channelId: "C1",
          destinationId: await automationDestinationId(appContext.sql.db(), {
            platform: "slack",
            teamId: "T123",
            channelId: "C1",
          }),
          createdAtMs: 1_000,
          creatorIdentityId: creator.id,
          creatorSlackUserId: "U1",
          id: "sched_1",
          instruction: "Build the thing.",
          kind: "scheduled",
          record: {} as never,
          status: "active",
          teamId: "T123",
        });
      await appContext.sql.db().insert(juniorAutomationRuns).values({
        automationId: "sched_1",
        conversationId: threadId,
        id: "run_1",
        status: "running",
      });
      const watchTurn = systemRun(threadId, "automation-watch-turn");
      const child = await spawn(watchTurn, "call-spawn", "builder");
      const grandchild = await spawn(child, "call-spawn-nested");

      await createPullRequest(watchTurn);
      await createPullRequest(grandchild);
      expect(opened.map(({ body }) => body)).toEqual(
        Array(2).fill(
          expect.stringMatching(/automation `sched_1`.* · Run ID `run_1`\./),
        ),
      );
    } finally {
      await fixture.close();
    }
  });

  it("rejects a pull request when nobody asked for the work", async () => {
    const {
      createPullRequest,
      fixture,
      opened,
      spawn,
      app: appContext,
    } = await prepare();
    try {
      const dispatch = await createAgentDispatchTestRecord(
        appContext,
        "plugin-dispatch",
        undefined,
        { kind: "plugin_dispatch" },
      );
      const threadId = getDispatchThreadId(dispatch);
      await appContext.stores.conversations.recordActivity({
        conversationId: threadId,
        destination,
        nowMs: 1_000,
        source: "scheduler",
      });
      const child = await spawn(
        systemRun(threadId, "dispatch-turn"),
        "call-spawn-dispatch",
      );

      await expect(createPullRequest(child)).rejects.toThrow(
        "Cannot open a pull request: no person or Automation run asked for this work.",
      );
      expect(opened).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
