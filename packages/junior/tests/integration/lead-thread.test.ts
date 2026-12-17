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
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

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

function personRun(threadId: string, person: User, turnId: string): AgentRun {
  return {
    actor: webActorFromUser(person),
    threadId,
    destination: { platform: "local", threadId },
    instruction: { text: "Check the deploy." },
    source: createWebSource(threadId, "public"),
    turnId,
  };
}

async function startAgent(
  args: {
    threadId: string;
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
    personRun(args.threadId, args.person, args.turnId ?? "lead-turn"),
    {
      maxAgentDepth: args.maxAgentDepth ?? testApp().config.bot.maxAgentDepth,
      queue: args.queue,
      state: args.state,
    },
  )!;
  const { childThreadId } = await spawn(
    { kind: "thread", task: input.task ?? "Check the deploy.", ...input },
    { toolCallId },
  );
  return childThreadId;
}

async function treeRows(threadIds: string[]) {
  const rows = await testApp()
    .sql.db()
    .select({
      threadId: juniorThreads.threadId,
      parentThreadId: juniorThreads.parentThreadId,
      rootThreadId: juniorThreads.rootThreadId,
      spaceId: juniorThreads.spaceId,
      visibility: juniorThreads.visibility,
      destinationId: juniorThreads.destinationId,
      location: juniorThreads.location,
    })
    .from(juniorThreads)
    .where(inArray(juniorThreads.threadId, threadIds));
  return Object.fromEntries(rows.map((row) => [row.threadId, row]));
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
    expect((await spaceLead(ana, "Other")).lead.threadId).not.toBe(
      first.threadId,
    );

    await updateSpace(testApp(), space.id, { name: "Billing cutover" });
    expect(
      await testApp().stores.threads.get({
        threadId: first.threadId,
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
      threadId: lead.threadId,
      person: ana,
      queue: harness.queue,
      state: harness.state,
    };

    const started = await startAgent(leadTurn, "call-1", {
      task: "Unpublish abc.png from the public image host.",
      title: "Image cleanup",
    });

    expect(
      await testApp().stores.threads.get({
        threadId: started,
      }),
    ).toMatchObject({
      kind: "thread",
      parentThreadId: lead.threadId,
      spaceId: space.id,
      title: "Image cleanup",
      rootThreadId: lead.threadId,
      visibility: "public",
    });
    expect((await treeRows([started]))[started]).toMatchObject({
      rootThreadId: lead.threadId,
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
      { ...leadTurn, threadId: started },
      "call-grandchild",
    );
    const greatGrandchild = await startAgent(
      { ...leadTurn, threadId: grandchild },
      "call-great-grandchild",
    );
    expect((await treeRows([greatGrandchild]))[greatGrandchild]).toMatchObject({
      parentThreadId: grandchild,
      rootThreadId: lead.threadId,
    });
    await expect(
      startAgent({ ...leadTurn, threadId: greatGrandchild }, "call-too-deep"),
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

    const { threadId } = await createAndEnqueueThread(
      testApp(),
      {
        actor: webActorFromUser(bo),
        idempotencyKey: "lead-direct-bo",
        spaceRootThreadId: lead.threadId,
        message: "Check the deploy.",
      },
      { queue: harness.queue, state: harness.state },
    );

    expect(await testApp().stores.threads.get({ threadId })).toMatchObject({
      actor: expect.objectContaining({ email: bo.email }),
      parentThreadId: lead.threadId,
      spaceId: space.id,
      rootThreadId: lead.threadId,
    });
    const feed = await readThreadFeed(testApp(), {
      spaceId: space.id,
      viewer: ana,
    });
    expect(feed.threads.map((thread) => thread.threadId)).toEqual([threadId]);

    expect(
      (await readThreadFeed(testApp(), { viewer: ana })).threads.map(
        (thread) => thread.threadId,
      ),
    ).not.toContain(threadId);
  });

  it("moves a Conversation and its child agents into, between, and out of Spaces", async () => {
    const harness = await createThreadWorkHarness(
      testApp(),
      readRunsAgentRunner().agentRunner,
    );
    const ana = await signedInViewer(testApp(), "lead-move@example.com");
    const first = await spaceLead(ana, "Deploys");
    const second = await spaceLead(ana, "Billing");
    const { threadId } = await createAndEnqueueThread(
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
        threadId,
        person: ana,
        queue: harness.queue,
        state: harness.state,
      },
      "call-move-child",
    );
    const target = (space: typeof first) => ({
      rootThreadId: space.lead.threadId,
      spaceId: space.space.id,
    });

    await expect(
      setThreadSpace(testApp(), threadId, target(first), null),
    ).resolves.toBeUndefined();
    const firstLeadDestination = (await treeRows([first.lead.threadId]))[
      first.lead.threadId
    ]!.destinationId;
    expect(await treeRows([threadId, child])).toMatchObject({
      [threadId]: {
        destinationId: firstLeadDestination,
        parentThreadId: first.lead.threadId,
        rootThreadId: first.lead.threadId,
      },
      [child]: {
        destinationId: firstLeadDestination,
        parentThreadId: threadId,
        rootThreadId: first.lead.threadId,
      },
    });
    expect(
      await testApp().stores.threads.get({ threadId: child }),
    ).toMatchObject({ spaceId: first.space.id });

    await expect(
      setThreadSpace(testApp(), threadId, target(second), null),
    ).resolves.toBe("moved");
    await setThreadSpace(testApp(), threadId, target(second), first.space.id);
    expect(await treeRows([threadId, child])).toMatchObject({
      [threadId]: {
        parentThreadId: second.lead.threadId,
        rootThreadId: second.lead.threadId,
      },
      [child]: { rootThreadId: second.lead.threadId },
    });

    await setThreadSpace(testApp(), threadId, null, second.space.id);
    const left = await treeRows([threadId, child]);
    expect(left).toMatchObject({
      [threadId]: {
        parentThreadId: null,
        rootThreadId: threadId,
      },
      [child]: {
        destinationId: left[threadId]!.destinationId,
        parentThreadId: threadId,
        rootThreadId: threadId,
      },
    });
    expect(left[threadId]!.destinationId).not.toBe(
      (await treeRows([second.lead.threadId]))[second.lead.threadId]!
        .destinationId,
    );
    expect(await testApp().stores.threads.get({ threadId })).not.toHaveProperty(
      "spaceId",
    );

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
      parentThreadId: null,
      rootThreadId: secret,
    });

    await expect(
      setThreadSpace(
        testApp(),
        first.lead.threadId,
        target(second),
        first.space.id,
      ),
    ).resolves.toBe("not_found");
  });

  it("drops a Slack Conversation's own Location when it moves into a Space", async () => {
    const ana = await signedInViewer(testApp(), "lead-slack@example.com");
    const { lead, space } = await spaceLead(ana);
    const slack = await recordSlackRoot(
      testApp().stores.threads,
      "1700000000.000710",
    );
    const slackDestination = (await testApp().stores.threads.get({
      threadId: slack,
    }))!.destination!;

    await setThreadSpace(
      testApp(),
      slack,
      { rootThreadId: lead.threadId, spaceId: space.id },
      null,
    );

    const rows = await treeRows([slack, lead.threadId]);
    expect(rows[slack]).toMatchObject({
      destinationId: rows[lead.threadId]!.destinationId,
      location: null,
      parentThreadId: lead.threadId,
    });
    await testApp().stores.threads.recordActivity({
      threadId: slack,
      destination: slackDestination,
      nowMs: Date.now(),
      source: "slack",
    });
    const moved = await testApp().stores.threads.get({
      threadId: slack,
    });
    await testApp().stores.threads.recordExecution({
      threadId: slack,
      createdAtMs: moved!.createdAtMs,
      destination: slackDestination,
      execution: { status: "idle", updatedAtMs: Date.now() },
      lastActivityAtMs: Date.now(),
      metrics: null,
      updatedAtMs: Date.now(),
    });
    expect((await treeRows([slack]))[slack]).toMatchObject({
      destinationId: rows[lead.threadId]!.destinationId,
      location: null,
    });

    await expect(
      setThreadSpace(testApp(), slack, null, space.id),
    ).resolves.toBe(undefined);
    const own = (await treeRows([slack]))[slack]!.destinationId;
    expect(own).not.toBe(rows[lead.threadId]!.destinationId);
    await testApp().stores.threads.recordActivity({
      threadId: slack,
      destination: slackDestination,
      nowMs: Date.now(),
      source: "slack",
    });
    expect((await treeRows([slack]))[slack]).toMatchObject({
      destinationId: own,
      location: null,
      parentThreadId: null,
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
        threadId: lead.threadId,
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
          threadId: lead.threadId,
          state: harness.state,
        })
      )?.messages.map((message) => message.input.text) ?? [];

    await lifecycle.start({
      threadId: child,
      createdAtMs: Date.now(),
      inputMessageIds: ["person-message-1"],
      surface: "internal",
      turnId: "child-turn-1",
    });
    await lifecycle.complete({
      threadId: child,
      createdAtMs: Date.now(),
      outcome: "success",
      turnId: "child-turn-1",
    });
    expect(await leadMailbox()).toEqual([
      expect.stringMatching(/status="done"[\s\S]*end with `noReply`\./),
    ]);

    await lifecycle.fail({
      threadId: child,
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
        threadId: lead.threadId,
        person: ana,
        queue: harness.queue,
        state: harness.state,
      },
      "call-private",
    );
    expect(
      await testApp().stores.threads.get({
        threadId: started,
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
      canReadThread(testApp().sql.db(), lead.threadId, started),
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
      ).threads.map((thread) => thread.threadId);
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
            ...(leadId ? { spaceRootThreadId: leadId } : undefined),
          },
          { queue, state },
        )
      ).threadId;
    const boInSpace = await start(bo, "lead-steer-bo-space", lead.threadId);
    const anaOutside = await start(ana, "lead-steer-ana");
    const boOutside = await start(bo, "lead-steer-bo");

    const send = async (to: string, toolCallId: string) =>
      await createMessageAgentTool(
        bindMessageAgent(
          testApp(),
          personRun(lead.threadId, ana, "lead-steer-turn"),
          { queue, state },
        )!,
      ).execute!({ text: "Please hurry.", to }, { toolCallId });

    await expect(send(boInSpace, "call-space")).resolves.toMatchObject({
      thread_id: boInSpace,
    });
    await expect(send(anaOutside, "call-ana")).resolves.toMatchObject({
      thread_id: anaOutside,
    });
    await expect(send(boOutside, "call-bo")).resolves.toMatchObject({
      thread_id: boOutside,
    });
  });
});
