import { createWebSource, type User } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { canReadThread } from "@/threads/access";
import { readThreadFeed } from "@/threads/list";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import type { AgentRun } from "@/chat/agent/types";
import { createAndEnqueueThread, webActorFromUser } from "@/threads/web-input";
import { ThreadTurnLifecycleService } from "@/threads/turn-lifecycle";
import { getSpaceRoot } from "@/spaces/root";
import { setThreadSpace } from "@/spaces/threads";
import { createSpace, readSpace, updateSpace } from "@/spaces/store";
import { createMessageAgentTool } from "@/chat/tools/runtime/message-agent";
import { getThreadWorkState } from "@/chat/task-execution/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { juniorThreads } from "@/db/schema";
import { inArray } from "drizzle-orm";
import type { StateAdapter } from "chat";
import { createThreadWorkHarness } from "../fixtures/thread-work";
import { recordSlackRoot } from "../fixtures/thread-status";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

function readRunsAgentRunner() {
  const runs: AgentRun[] = [];
  return {
    agentRunner: {
      run: async (run: AgentRun): Promise<never> => {
        runs.push(run);
        throw new Error("stop after reading the run");
      },
    },
    runs,
  };
}

async function spaceLead(
  member: User,
  name = "Deploys",
  visibility: "private" | "public" = "public",
) {
  const space = await createSpace(testApp(), {
    creator: member,
    instructions: null,
    visibility,
    name,
  });
  return { lead: await getSpaceRoot(testApp(), space.id), space };
}

function personRun(
  conversationId: string,
  person: User,
  turnId: string,
): AgentRun {
  return {
    actor: webActorFromUser(person),
    conversationId,
    destination: { platform: "local", conversationId },
    instruction: { text: "Check the deploy." },
    source: createWebSource(conversationId, "public"),
    turnId,
  };
}

async function startAgent(
  args: {
    conversationId: string;
    maxAgentDepth?: number;
    person: User;
    queue: ThreadWorkQueue;
    state: StateAdapter;
    turnId?: string;
  },
  toolCallId: string,
  input: { task?: string; title?: string } = {},
) {
  const spawn = bindSpawnAgent(
    testApp(),
    personRun(args.conversationId, args.person, args.turnId ?? "lead-turn"),
    {
      maxAgentDepth: args.maxAgentDepth ?? testApp().config.bot.maxAgentDepth,
      queue: args.queue,
      state: args.state,
    },
  )!;
  const { childConversationId } = await spawn(
    { kind: "thread", task: input.task ?? "Check the deploy.", ...input },
    { toolCallId },
  );
  return childConversationId;
}

async function treeRows(conversationIds: string[]) {
  const rows = await testApp()
    .sql.db()
    .select({
      conversationId: juniorThreads.conversationId,
      parentConversationId: juniorThreads.parentConversationId,
      rootConversationId: juniorThreads.rootConversationId,
      spaceId: juniorThreads.spaceId,
      visibility: juniorThreads.visibility,
      destinationId: juniorThreads.destinationId,
      location: juniorThreads.location,
    })
    .from(juniorThreads)
    .where(inArray(juniorThreads.conversationId, conversationIds));
  return Object.fromEntries(rows.map((row) => [row.conversationId, row]));
}

describe("Lead", () => {
  it("keeps one public root for each Space, named for the Space", async () => {
    const ana = await signedInViewer(testApp(), "lead-ana@example.com");
    const space = await createSpace(testApp(), {
      creator: ana,
      instructions: null,
      visibility: "public",
      name: "Billing migration",
    });

    const first = await getSpaceRoot(testApp(), space.id);
    expect(first).toMatchObject({
      kind: "thread",
      spaceId: space.id,
      title: "Billing migration",
      visibility: "public",
    });
    expect((await spaceLead(ana, "Other")).lead.conversationId).not.toBe(
      first.conversationId,
    );

    await updateSpace(testApp(), space.id, { name: "Billing cutover" });
    expect(
      await testApp().stores.conversations.get({
        conversationId: first.conversationId,
      }),
    ).toMatchObject({ title: "Billing cutover" });
    expect((await readSpace(testApp(), ana.id, space.id))?.name).toBe(
      "Billing cutover",
    );

    const led = await createSpace(testApp(), {
      creator: ana,
      instructions: null,
      visibility: "public",
      name: "Mobile release",
      kind: "lead",
    });
    expect(await getSpaceRoot(testApp(), led.id)).toMatchObject({
      kind: "lead",
      spaceId: led.id,
      title: "Mobile release",
    });
  });

  it("starts Space work as a child Conversation that runs as the member who asked", async () => {
    const runner = readRunsAgentRunner();
    const harness = await createThreadWorkHarness(
      testApp(),
      runner.agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-start@example.com");
    const { lead, space } = await spaceLead(ana);
    const leadTurn = {
      conversationId: lead.conversationId,
      person: ana,
      queue: harness.queue,
      state: harness.state,
    };

    const started = await startAgent(leadTurn, "call-1", {
      task: "Unpublish abc.png from the public image host.",
      title: "Image cleanup",
    });

    expect(
      await testApp().stores.conversations.get({
        conversationId: started,
      }),
    ).toMatchObject({
      kind: "thread",
      parentConversationId: lead.conversationId,
      spaceId: space.id,
      title: "Image cleanup",
      rootConversationId: lead.conversationId,
      visibility: "public",
    });
    expect((await treeRows([started]))[started]).toMatchObject({
      rootConversationId: lead.conversationId,
      spaceId: null,
    });
    await harness.process(harness.queue.takeMessageFor(started));
    expect(runner.runs[0]!.actor).toMatchObject({
      platform: "web",
      userId: ana.id,
    });

    for (let index = 0; index < 7; index += 1) {
      await startAgent(leadTurn, `call-more-${index}`);
    }
    await expect(startAgent(leadTurn, "call-ninth")).rejects.toThrow(
      "Parent already has 8 active child agents",
    );
    const grandchild = await startAgent(
      { ...leadTurn, conversationId: started },
      "call-grandchild",
    );
    const greatGrandchild = await startAgent(
      { ...leadTurn, conversationId: grandchild },
      "call-great-grandchild",
    );
    expect((await treeRows([greatGrandchild]))[greatGrandchild]).toMatchObject({
      parentConversationId: grandchild,
      rootConversationId: lead.conversationId,
    });
    await expect(
      startAgent(
        { ...leadTurn, conversationId: greatGrandchild },
        "call-too-deep",
      ),
    ).rejects.toThrow("only 2 level(s) of child agents can start their own");
  });

  it("starts work that a person begins in a Space as a child of the Lead", async () => {
    const harness = await createThreadWorkHarness(
      testApp(),
      readRunsAgentRunner().agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-direct@example.com");
    const bo = await signedInViewer(testApp(), "lead-direct-bo@example.com");
    const { lead, space } = await spaceLead(ana);

    const { threadId: conversationId } = await createAndEnqueueThread(
      testApp(),
      {
        actor: webActorFromUser(bo),
        idempotencyKey: "lead-direct-bo",
        spaceRootConversationId: lead.conversationId,
        message: "Check the deploy.",
      },
      { queue: harness.queue, state: harness.state },
    );

    expect(
      await testApp().stores.conversations.get({ conversationId }),
    ).toMatchObject({
      actor: expect.objectContaining({ email: bo.email }),
      parentConversationId: lead.conversationId,
      spaceId: space.id,
      rootConversationId: lead.conversationId,
    });
    const feed = await readThreadFeed(testApp(), {
      spaceId: space.id,
      viewer: ana,
    });
    expect(feed.threads.map((conversation) => conversation.threadId)).toEqual([
      conversationId,
    ]);

    expect(
      (await readThreadFeed(testApp(), { viewer: ana })).threads.map(
        (conversation) => conversation.threadId,
      ),
    ).not.toContain(conversationId);
  });

  it("moves a Conversation and its child agents into, between, and out of Spaces", async () => {
    const harness = await createThreadWorkHarness(
      testApp(),
      readRunsAgentRunner().agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-move@example.com");
    const first = await spaceLead(ana, "Deploys");
    const second = await spaceLead(ana, "Billing");
    const { threadId: conversationId } = await createAndEnqueueThread(
      testApp(),
      {
        actor: webActorFromUser(ana),
        idempotencyKey: "lead-move",
        message: "Check the deploy.",
      },
      { queue: harness.queue, state: harness.state },
    );
    const child = await startAgent(
      {
        conversationId,
        person: ana,
        queue: harness.queue,
        state: harness.state,
      },
      "call-move-child",
    );
    const target = (space: typeof first) => ({
      rootConversationId: space.lead.conversationId,
      spaceId: space.space.id,
    });

    await expect(
      setThreadSpace(testApp(), conversationId, target(first), null),
    ).resolves.toBeUndefined();
    const firstLeadDestination = (await treeRows([first.lead.conversationId]))[
      first.lead.conversationId
    ]!.destinationId;
    expect(await treeRows([conversationId, child])).toMatchObject({
      [conversationId]: {
        destinationId: firstLeadDestination,
        parentConversationId: first.lead.conversationId,
        rootConversationId: first.lead.conversationId,
      },
      [child]: {
        destinationId: firstLeadDestination,
        parentConversationId: conversationId,
        rootConversationId: first.lead.conversationId,
      },
    });
    expect(
      await testApp().stores.conversations.get({ conversationId: child }),
    ).toMatchObject({ spaceId: first.space.id });

    await expect(
      setThreadSpace(testApp(), conversationId, target(second), null),
    ).resolves.toBe("moved");
    await setThreadSpace(
      testApp(),
      conversationId,
      target(second),
      first.space.id,
    );
    expect(await treeRows([conversationId, child])).toMatchObject({
      [conversationId]: {
        parentConversationId: second.lead.conversationId,
        rootConversationId: second.lead.conversationId,
      },
      [child]: { rootConversationId: second.lead.conversationId },
    });

    await setThreadSpace(testApp(), conversationId, null, second.space.id);
    const left = await treeRows([conversationId, child]);
    expect(left).toMatchObject({
      [conversationId]: {
        parentConversationId: null,
        rootConversationId: conversationId,
      },
      [child]: {
        destinationId: left[conversationId]!.destinationId,
        parentConversationId: conversationId,
        rootConversationId: conversationId,
      },
    });
    expect(left[conversationId]!.destinationId).not.toBe(
      (await treeRows([second.lead.conversationId]))[
        second.lead.conversationId
      ]!.destinationId,
    );
    expect(
      await testApp().stores.conversations.get({ conversationId }),
    ).not.toHaveProperty("spaceId");

    const { threadId: secret } = await createAndEnqueueThread(
      testApp(),
      {
        actor: webActorFromUser(ana),
        idempotencyKey: "lead-move-private",
        message: "Check my notes.",
        visibility: "private",
      },
      { queue: harness.queue, state: harness.state },
    );
    await expect(
      setThreadSpace(testApp(), secret, target(first), null),
    ).resolves.toBe("private");
    expect((await treeRows([secret]))[secret]).toMatchObject({
      parentConversationId: null,
      rootConversationId: secret,
    });

    await expect(
      setThreadSpace(
        testApp(),
        first.lead.conversationId,
        target(second),
        first.space.id,
      ),
    ).resolves.toBe("not_found");
  });

  it("drops a Slack Conversation's own Location when it moves into a Space", async () => {
    const ana = await signedInViewer(testApp(), "lead-slack@example.com");
    const { lead, space } = await spaceLead(ana);
    const slack = await recordSlackRoot(
      testApp().stores.conversations,
      "1700000000.000710",
    );
    const slackDestination = (await testApp().stores.conversations.get({
      conversationId: slack,
    }))!.destination!;

    await setThreadSpace(
      testApp(),
      slack,
      { rootConversationId: lead.conversationId, spaceId: space.id },
      null,
    );

    const rows = await treeRows([slack, lead.conversationId]);
    expect(rows[slack]).toMatchObject({
      destinationId: rows[lead.conversationId]!.destinationId,
      location: null,
      parentConversationId: lead.conversationId,
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: slack,
      destination: slackDestination,
      nowMs: Date.now(),
      source: "slack",
    });
    const moved = await testApp().stores.conversations.get({
      conversationId: slack,
    });
    await testApp().stores.conversations.recordExecution({
      conversationId: slack,
      createdAtMs: moved!.createdAtMs,
      destination: slackDestination,
      execution: { status: "idle", updatedAtMs: Date.now() },
      lastActivityAtMs: Date.now(),
      metrics: null,
      updatedAtMs: Date.now(),
    });
    expect((await treeRows([slack]))[slack]).toMatchObject({
      destinationId: rows[lead.conversationId]!.destinationId,
      location: null,
    });

    await expect(
      setThreadSpace(testApp(), slack, null, space.id),
    ).resolves.toBe(undefined);
    const own = (await treeRows([slack]))[slack]!.destinationId;
    expect(own).not.toBe(rows[lead.conversationId]!.destinationId);
    await testApp().stores.conversations.recordActivity({
      conversationId: slack,
      destination: slackDestination,
      nowMs: Date.now(),
      source: "slack",
    });
    expect((await treeRows([slack]))[slack]).toMatchObject({
      destinationId: own,
      location: null,
      parentConversationId: null,
    });
  });

  it("starts a Lead Turn for each result of its child, as for any parent", async () => {
    const harness = await createThreadWorkHarness(
      testApp(),
      readRunsAgentRunner().agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-done@example.com");
    const { lead } = await spaceLead(ana);
    const child = await startAgent(
      {
        conversationId: lead.conversationId,
        person: ana,
        queue: harness.queue,
        state: harness.state,
      },
      "call-done-child",
      { title: "Deploy check" },
    );
    const lifecycle = new ThreadTurnLifecycleService(testApp().stores.events, {
      app: testApp(),
      watchQueue: () => harness.queue,
    });
    const leadMailbox = async () =>
      (
        await getThreadWorkState({
          conversationId: lead.conversationId,
          state: harness.state,
        })
      )?.messages.map((message) => message.input.text) ?? [];

    await lifecycle.start({
      conversationId: child,
      createdAtMs: Date.now(),
      inputMessageIds: ["person-message-1"],
      surface: "internal",
      turnId: "child-turn-1",
    });
    await lifecycle.complete({
      conversationId: child,
      createdAtMs: Date.now(),
      outcome: "success",
      turnId: "child-turn-1",
    });
    expect(await leadMailbox()).toEqual([
      expect.stringMatching(/status="done"[\s\S]*end with `noReply`\./),
    ]);

    await lifecycle.fail({
      conversationId: child,
      createdAtMs: Date.now(),
      failureCode: "agent_run_failed",
      turnId: "child-turn-2",
    });
    expect(await leadMailbox()).toEqual([
      expect.stringMatching(/status="done"/),
      expect.stringMatching(/status="failed"[\s\S]*<\/agent-result>$/),
    ]);
  });

  it("keeps a private Space's work with its members", async () => {
    const harness = await createThreadWorkHarness(
      testApp(),
      readRunsAgentRunner().agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-private@example.com");
    const bo = await signedInViewer(testApp(), "lead-private-bo@example.com");
    const { lead, space } = await spaceLead(ana, "Payroll audit", "private");
    expect(lead.visibility).toBe("private");
    const started = await startAgent(
      {
        conversationId: lead.conversationId,
        person: ana,
        queue: harness.queue,
        state: harness.state,
      },
      "call-private",
    );
    expect(
      await testApp().stores.conversations.get({
        conversationId: started,
      }),
    ).toMatchObject({ spaceId: space.id, visibility: "private" });

    const { threadId: outside } = await createAndEnqueueThread(
      testApp(),
      {
        actor: webActorFromUser(bo),
        idempotencyKey: "lead-private-outside",
        message: "Check the deploy.",
      },
      { queue: harness.queue, state: harness.state },
    );
    await expect(
      canReadThread(testApp().sql.db(), lead.conversationId, started),
    ).resolves.toBe(true);
    await expect(
      canReadThread(testApp().sql.db(), outside, started),
    ).resolves.toBe(false);
    const listed = async (viewer: User) =>
      (
        await readThreadFeed(testApp(), {
          spaceId: space.id,
          viewer,
        })
      ).threads.map((conversation) => conversation.threadId);
    expect(await listed(ana)).toEqual([started]);
    expect(await listed(bo)).toEqual([]);
  });

  it("steers its children and other public roots, as any root", async () => {
    const runner = readRunsAgentRunner();
    const { queue, state } = await createThreadWorkHarness(
      testApp(),
      runner.agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-steer@example.com");
    const bo = await signedInViewer(testApp(), "lead-other@example.com");
    const { lead } = await spaceLead(ana);
    const start = async (person: User, key: string, leadId?: string) =>
      (
        await createAndEnqueueThread(
          testApp(),
          {
            actor: webActorFromUser(person),
            idempotencyKey: key,
            message: "Check the deploy.",
            ...(leadId ? { spaceRootConversationId: leadId } : undefined),
          },
          { queue, state },
        )
      ).threadId;
    const boInSpace = await start(
      bo,
      "lead-steer-bo-space",
      lead.conversationId,
    );
    const anaOutside = await start(ana, "lead-steer-ana");
    const boOutside = await start(bo, "lead-steer-bo");

    const send = async (to: string, toolCallId: string) =>
      await createMessageAgentTool(
        bindMessageAgent(
          testApp(),
          personRun(lead.conversationId, ana, "lead-steer-turn"),
          { queue, state },
        )!,
      ).execute!({ text: "Please hurry.", to }, { toolCallId });

    await expect(send(boInSpace, "call-space")).resolves.toMatchObject({
      conversation_id: boInSpace,
    });
    await expect(send(anaOutside, "call-ana")).resolves.toMatchObject({
      conversation_id: anaOutside,
    });
    await expect(send(boOutside, "call-bo")).resolves.toMatchObject({
      conversation_id: boOutside,
    });
  });
});
