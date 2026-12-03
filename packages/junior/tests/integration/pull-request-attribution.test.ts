import path from "node:path";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import {
  createEventSource,
  createSlackSource,
} from "@sentry/junior-plugin-api";
import { defineJuniorPlugins } from "@/app";
import { getDispatchConversationId } from "@/chat/agent-dispatch/store";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import type { AgentRun } from "@/chat/agent/types";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { credentialContextForActor } from "@/chat/credentials/context";
import { juniorAutomationRuns, juniorAutomations } from "@/db/schema";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { upsertIdentity } from "@/chat/identities/sql";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { migratePluginSchemas } from "@/chat/plugins/migrations";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { createAgentDispatchTestRecord } from "../fixtures/agent-dispatch";
import { createConversationWorkHarness } from "../fixtures/conversation-work";
import {
  destination,
  prepareSlackParentConversation,
  slackDestination,
  slackSpawnInput,
  slackParentConversationId,
} from "../fixtures/child-agents";
import { createTestApp } from "../fixtures/test-app";
import { automationDestinationId } from "@/chat/automations/destination-id";

const person = slackSpawnInput.actor;
const checksFailedSource = createEventSource({
  eventKey: "check_run:1",
  eventType: "pull_request.checks.failed",
  identifier: "getsentry/junior#1591",
  namespace: "github",
});

/** A Turn that a system Actor runs on one Conversation, such as a Watch Event. */
function systemRun(conversationId: string, turnId: string): AgentRun {
  return {
    actor: EVENT_SYSTEM_ACTOR,
    conversationId,
    credentialContext: credentialContextForActor(EVENT_SYSTEM_ACTOR),
    destination:
      conversationId === slackParentConversationId
        ? slackDestination
        : destination,
    instruction: { text: "Checks failed." },
    source: checksFailedSource,
    turnId,
  };
}

/**
 * Start the GitHub plugin and a Slack root that a person started.
 * Integration tests do not run the agent, so the runner reads each Run and
 * stops it.
 */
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
  const { fixture } = await prepareSlackParentConversation(app);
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
    conversationId: slackParentConversationId,
    destination: slackDestination,
    nowMs: 2_000,
    source: "slack",
  });
  const runs: AgentRun[] = [];
  const harness = await createConversationWorkHarness(app, {
    run: async (run: AgentRun): Promise<never> => {
      runs.push(run);
      throw new Error("stop after reading the run");
    },
  });
  const { queue, state } = harness;
  const runOf = async (conversationId: string) => {
    await harness.process(queue.takeMessageFor(conversationId));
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
  /** Open a pull request from one Run through the GitHub plugin. */
  const createPullRequest = async (run: AgentRun) =>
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
        await readActorIdentity(app, run.actor!),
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
  // Credentials stay with the Turn Actor. A pull request from a system Turn
  // names the person who started the root Conversation.
  it("names the root Actor when a system Turn gives a child agent work", async () => {
    const { createPullRequest, fixture, message, opened, spawn } =
      await prepare();
    try {
      const personRun: AgentRun = {
        actor: person,
        conversationId: slackParentConversationId,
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
      const systemParent = systemRun(slackParentConversationId, "system-turn");
      const messaged = await message(systemParent, "builder", "call-fix");
      const spawned = await spawn(systemParent, "call-spawn-system");
      // A child that a system Turn starts runs as that Turn's Actor.
      expect(spawned.actor).toEqual(EVENT_SYSTEM_ACTOR);

      await createPullRequest(messaged);
      await createPullRequest(spawned);
      expect(opened.map(({ body }) => body)).toEqual(
        Array(2).fill(expect.stringContaining("via **Pat Requester**.")),
      );

      // A person who runs the Turn is never replaced by the root Actor, also
      // when Junior cannot name them.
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

  // Every Turn of an Automation run, and every child agent below it at any
  // depth, does the run's work, so its pull requests name the run.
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
      const conversationId = getDispatchConversationId(dispatch);
      await appContext.stores.conversations.recordActivity({
        conversationId,
        destination,
        nowMs: 1_000,
        source: "scheduler",
      });
      // The run writer links the run to its Conversation before the run's
      // agent acts.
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
        conversationId,
        id: "run_1",
        status: "running",
      });
      const watchTurn = systemRun(conversationId, "automation-watch-turn");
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

  // A root that the system started with no Automation run, such as a plugin
  // dispatch, has nobody to name.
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
      const conversationId = getDispatchConversationId(dispatch);
      await appContext.stores.conversations.recordActivity({
        conversationId,
        destination,
        nowMs: 1_000,
        source: "scheduler",
      });
      const child = await spawn(
        systemRun(conversationId, "dispatch-turn"),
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
