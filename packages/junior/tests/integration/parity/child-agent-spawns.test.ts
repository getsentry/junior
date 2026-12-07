// What startAgent refuses or replays, and what a spawned child gets from
// its parent: the active-child cap, the depth limit, replays of one call, a
// stopped parent, titles, the parent's Actor and agent config, the child's
// stored person and task Message, and a spawn whose transaction rolls back,
// on each engine.
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { conversationDetailReportSchema } from "@/api/schema";
import { juniorConversationEvents } from "@/db/schema/conversation-events";
import { juniorConversations } from "@/db/schema/conversations";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  delegate,
  listAgents,
  messageAgent,
  promptWith,
  requestsWith,
  resultsIn,
  rootResults,
  startAgent,
  toolResults,
} from "../../fixtures/agent-teams";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { failFirstCommit } from "../../fixtures/commit-fault";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const CAP = 8;

const testApp = useAppContext();
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;

describe.each(ENGINES)(
  "child agent spawns on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:spawn-active-child-cap", () => {
      it("refuses a ninth child while eight have open work", async () => {
        const tasks = Array.from(
          { length: CAP + 1 },
          (_, index) => `TASK-CAP-${index}.`,
        );
        // Each child waits, so all eight stay active through the spawns.
        const held = heldReply("Cap done.");
        const { fixture, run } = await delegate(
          engine,
          calls(...tasks.map((task) => startAgent({ task }))),
          {
            text: () => {
              held.release();
              return "Started.";
            },
          },
        );
        for (const task of tasks) {
          fixture.model.replyIn(task, held.step, ...SPARE_STEPS);
        }

        const prompts = await run();

        const results = rootResults(prompts, 1);
        const refused = results.findIndex((result) => !result.startsWith("{"));
        expect(results[refused]).toBe(
          `Parent already has ${CAP} active child agents (limit ${CAP}). Wait for active children to finish before you start more.`,
        );
        expect(results.filter((result) => result.startsWith("{"))).toHaveLength(
          CAP,
        );
        expect(promptWith(prompts, tasks[refused]!)).toBeUndefined();
      });
    });

    describe("agent-teams:spawn-depth-limit", () => {
      it("lets a child start one of its own, and refuses its grandchild", async () => {
        const { fixture, run } = await delegate(
          { engine, limits: { maxAgentDepth: 1 } },
          calls(startAgent({ task: "TASK-DEPTH-1." })),
        );
        fixture.model.replyIn(
          "TASK-DEPTH-1",
          calls(startAgent({ task: "TASK-DEPTH-2." })),
          "Depth 1 done.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn(
          "TASK-DEPTH-2",
          calls(startAgent({ task: "TASK-DEPTH-3." })),
          "Depth 2 done.",
          ...SPARE_STEPS,
        );

        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const all = fixture.model.agentPrompts();
        expect(JSON.parse(resultsIn(prompts, "TASK-DEPTH-1")[0]!)).toEqual({
          conversation_id: expect.stringMatching(/^agent:/),
        });
        expect(resultsIn(all, "TASK-DEPTH-2")[0]).toBe(
          "This agent cannot start child agents: only 1 level(s) of child agents can start their own. Do the work in this agent instead.",
        );
        expect(promptWith(all, "TASK-DEPTH-3")).toBeUndefined();
      });
    });

    describe("agent-teams:spawn-idempotent-replay", () => {
      it("returns the first child for a replayed call, and sends no new task", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls({
            ...startAgent({ task: "TASK-REPLAY.", name: "replayer" }),
            id: "toolu_spawn_replay",
          }),
          calls({
            ...startAgent({ task: "TASK-REPLAY-AGAIN.", name: "replayer" }),
            id: "toolu_spawn_replay",
          }),
        );
        fixture.model.replyIn("TASK-REPLAY", "Replay done.", ...SPARE_STEPS);

        const prompts = await run();

        const [first] = rootResults(prompts, 1);
        expect(rootResults(prompts, 2)).toEqual([first]);
        expect(requestsWith(prompts, "TASK-REPLAY.")).toBe(1);
        expect(promptWith(prompts, "TASK-REPLAY-AGAIN")).toBeUndefined();
      });
    });

    describe("agent-teams:spawn-replay-different-input", () => {
      it("refuses a replayed call that names another child", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls({
            ...startAgent({ task: "TASK-REUSED.", name: "first" }),
            id: "toolu_spawn_reused",
          }),
          calls({
            ...startAgent({ task: "TASK-REUSED.", name: "second" }),
            id: "toolu_spawn_reused",
          }),
        );
        fixture.model.replyIn("TASK-REUSED", "Reused done.", ...SPARE_STEPS);

        const prompts = await run();

        expect(rootResults(prompts, 2)[0]).toContain(
          "Spawn idempotency key was reused with different input",
        );
        expect(requestsWith(prompts, "TASK-REUSED")).toBe(1);
      });
    });

    describe("agent-teams:spawn-title", () => {
      it("names a child by its title, and titles an untitled child", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-TITLED.", title: "Deploy check" }),
            startAgent({ task: "TASK-UNTITLED." }),
          ),
          calls(listAgents),
        );
        fixture.model.replyIn("TASK-TITLED", "Titled done.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-UNTITLED",
          "Untitled done.",
          ...SPARE_STEPS,
        );

        const prompts = await run();

        const [titled, untitled] = rootResults(prompts, 1).map(
          (result) => JSON.parse(result).conversation_id,
        );
        const titles = Object.fromEntries(
          JSON.parse(rootResults(prompts, 2)[0]!).agents.map(
            (agent: { conversation_id: string; title: string }) => [
              agent.conversation_id,
              agent.title,
            ],
          ),
        );
        expect(titles[titled]).toBe("Deploy check");
        expect(titles[untitled]).toEqual(expect.any(String));
        expect(titles[untitled]).not.toBe("");
        await expect(
          fixture.conversationMetadata(titled),
        ).resolves.toMatchObject({ title: "Deploy check" });
      });
    });

    describe("agent-teams:spawn-actor-and-config", () => {
      it("runs each Turn of a child as the parent's Actor with its agent type", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({
              task: "TASK-SCOUT.",
              name: "scout",
              agent_type: "explore",
            }),
          ),
        );
        fixture.model.replyIn("MORE-SCOUT", "More done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-SCOUT", "Scout done.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("scout", "MORE-SCOUT")),
          "Sent.",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const actor = (text: string) =>
          messageTexts(promptWith(prompts, text)!)[0]!.match(
            /<actor>[^]*?<\/actor>/,
          )?.[0];
        expect(actor(PERSON_TEXT)).toContain("- user_id: U0TEST");
        for (const text of ["TASK-SCOUT", "MORE-SCOUT"]) {
          expect(actor(text)).toBe(actor(PERSON_TEXT));
        }
        // The second Turn keeps the stored agent type.
        expect(messageTexts(promptWith(prompts, "MORE-SCOUT")!).at(-1)).toMatch(
          /^<parent-agent-task>\nYou are an explore agent\. [^\n]+\n\nMORE-SCOUT\n<\/parent-agent-task>$/,
        );
      });
    });

    describe("agent-teams:spawn-child-identity", () => {
      it("stores a child as the parent's person, with its task as the parent's Message", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({
              task: "TASK-WHO.",
              name: "who",
              agent_type: "explore",
            }),
          ),
        );
        fixture.model.replyIn("TASK-WHO", "Who done.", ...SPARE_STEPS);
        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        const childId: string = JSON.parse(
          rootResults(prompts, 1)[0]!,
        ).conversation_id;

        const actorOf = async (conversationId: string) =>
          (
            await testApp()
              .sql.db()
              .select({ id: juniorConversations.actorIdentityId })
              .from(juniorConversations)
              .where(eq(juniorConversations.conversationId, conversationId))
          )[0]!.id;
        const personId = await actorOf(fixture.conversationId(THREAD_TS));
        expect(personId).not.toBeNull();
        expect(await actorOf(childId)).toBe(personId);
        const person = { email: "testuser@example.com", slackUserId: "U0TEST" };
        expect(
          conversationDetailReportSchema.parse(
            await (
              await fixture.dashboardRequest(
                "testuser@example.com",
                `/api/conversations/${encodeURIComponent(childId)}`,
              )
            ).json(),
          ),
        ).toMatchObject({
          actorIdentity: person,
          participants: [person],
          authors: { [personId!]: person },
        });
        // Main's Message of a parent task: the child model's input, a
        // mention that the Turn saves unreplied, from the system Identity.
        const [task] = await testApp()
          .sql.db()
          .select({
            actorIdentityId: juniorConversationEvents.actorIdentityId,
            payload: juniorConversationEvents.payload,
          })
          .from(juniorConversationEvents)
          .where(
            and(
              eq(juniorConversationEvents.conversationId, childId),
              eq(juniorConversationEvents.type, "message"),
            ),
          )
          .orderBy(asc(juniorConversationEvents.seq))
          .limit(1);
        expect(task).toMatchObject({
          actorIdentityId: "system",
          payload: {
            text: expect.stringMatching(
              /^<parent-agent-task>\nYou are an explore agent\. [^\n]+\n\nTASK-WHO\.\n<\/parent-agent-task>$/,
            ),
            meta: {
              explicitMention: true,
              replied: false,
              requestText: "TASK-WHO.",
            },
          },
        });
      });
    });

    describe("model-prompt:run-reasoning-override", () => {
      it("runs each Turn of a child at the reasoning level it started with", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({
              task: "TASK-LOW.",
              name: "low",
              reasoning_level: "low",
            }),
          ),
        );
        fixture.model.replyIn("MORE-LOW", "More done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-LOW", "Low done.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("low", "MORE-LOW")),
          "Sent.",
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const effort = (text: string) => promptWith(prompts, text)!.effort;
        expect(effort(PERSON_TEXT)).toBe("high");
        expect(effort("TASK-LOW")).toBe("low");
        expect(effort("MORE-LOW")).toBe("low");
      });
    });

    describe("agent-teams:spawn-stopped-parent-refused", () => {
      it("starts no child from a parent that a person stopped", async () => {
        const fixture = await createEngineFixture({ engine });
        const spawn = heldReply(calls(startAgent({ task: "TASK-STOPPED." })));
        fixture.model.reply(spawn, "Started.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-STOPPED", "Stopped done.", ...SPARE_STEPS);
        let rootId = "";
        const stopped = spawn.requested.then(async () => {
          await fixture.webRequest(
            `/api/conversations/${encodeURIComponent(rootId)}/stop`,
            { method: "POST" },
          );
          spawn.release();
        });

        rootId = await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();
        await stopped;
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(promptWith(prompts, "TASK-STOPPED")).toBeUndefined();
        // A spawn that still ran saw the stop.
        for (const result of prompts.flatMap(toolResults)) {
          expect(result).toBe(
            "This conversation is stopped, so it cannot give work to child agents. Do not start more work. End this turn.",
          );
        }
      });
    });

    describe("agent-teams:spawn-parent-turn-after-stop-can-give-work", () => {
      it("starts a child from the parent's next Turn after a stop", async () => {
        const fixture = await createEngineFixture({ engine });
        const held = heldReply("Held.");
        fixture.model.reply(held);
        fixture.model.replyIn(
          "AFTER-STOP",
          calls(startAgent({ task: "TASK-AFTER-STOP." })),
          "Started.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TASK-AFTER-STOP", "After done.", ...SPARE_STEPS);
        let rootId = "";
        const stopped = held.requested.then(async () => {
          await fixture.webRequest(
            `/api/conversations/${encodeURIComponent(rootId)}/stop`,
            { method: "POST" },
          );
          held.release();
        });
        rootId = await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();
        await stopped;
        await fixture.drain();

        await fixture.webMessage({
          text: "AFTER-STOP",
          conversationId: rootId,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(JSON.parse(resultsIn(prompts, "AFTER-STOP")[0]!)).toEqual({
          conversation_id: expect.stringMatching(/^agent:/),
        });
        expect(promptWith(prompts, "TASK-AFTER-STOP")).toBeDefined();
      });
    });

    describe("intake:child-parent-message", () => {
      it("ends a stopped child's stop with its parent's next message", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-WORKER.", name: "worker" })),
        );
        fixture.model.replyIn("MORE-WORK", "More done.", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-WORKER", "Worker done.", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("worker", "MORE-WORK")),
          "Sent.",
          ...SPARE_STEPS,
        );
        const prompts = await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        const childId = JSON.parse(rootResults(prompts, 1)[0]!).conversation_id;
        await fixture.dashboardRequest(
          "testuser@example.com",
          `/api/conversations/${encodeURIComponent(childId)}/stop`,
          { method: "POST" },
        );
        await fixture.drain();

        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const all = fixture.model.agentPrompts();
        expect(JSON.parse(resultsIn(all, "FOLLOW-UP")[0]!)).toEqual({
          conversation_id: childId,
          delivery: "started",
        });
        expect(promptWith(all, "MORE-WORK")).toBeDefined();
      });
    });

    describe("agent-teams:spawn-rollback-retry", () => {
      it("drops a spawn's task when the spawn's transaction rolls back, and runs it once on the retry", async () => {
        const spawn = calls({
          ...startAgent({ task: "TASK-ROLLBACK.", name: "rollback" }),
          id: "toolu_spawn_rollback",
        });
        const { fixture, run } = await delegate(engine, spawn, spawn);
        fixture.model.replyIn(
          "TASK-ROLLBACK",
          "Rollback done.",
          ...SPARE_STEPS,
        );
        // Injected fault: the first spawn's transaction fails at its commit,
        // after it wrote the child's task.
        await failFirstCommit(
          testApp().sql,
          "junior_conversations",
          "new.parent_conversation_id is not null",
        );

        await run();
        // Past both engines' worker leases, so the heartbeat finds any task
        // that waits with no wake.
        await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(rootResults(prompts, 1)).toEqual(["commit failed"]);
        const [retried] = rootResults(prompts, 2);
        const childId = JSON.parse(retried!).conversation_id as string;
        expect(
          await testApp()
            .sql.db()
            .select({ id: juniorConversations.conversationId })
            .from(juniorConversations)
            .where(
              eq(
                juniorConversations.parentConversationId,
                fixture.conversationId(THREAD_TS),
              ),
            ),
        ).toEqual([{ id: childId }]);
        // The task runs once, in one request that holds it once.
        const task = prompts.filter((prompt) =>
          promptWith([prompt], "TASK-ROLLBACK"),
        );
        expect(task).toHaveLength(1);
        expect(
          messageTexts(task[0]!).filter((text) =>
            text.includes("TASK-ROLLBACK"),
          ),
        ).toHaveLength(1);
      });
    });
  },
);
