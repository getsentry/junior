// Starting child agents with startAgent, messaging agents with messageAgent,
// listing the team with listAgents, and stopping and archiving child agents,
// on each engine.
import { describe, expect, it } from "vitest";
import { FORK_INSTRUCTIONS } from "@/chat/child-agents/fork-history";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { conversationDetailReportSchema } from "@/api/schema";
import { EVENT_WAIT_PER_EXTRA_MESSAGE_MS } from "@/chat/task-execution/mailbox-turn";
import {
  THREAD_TS,
  PERSON_TEXT,
  startAgent,
  messageAgent,
  listAgents,
  executeTool,
  resultChild,
  calls,
  SPARE_STEPS,
  toolResults,
  promptWith,
  rootPrompts,
  rootResults,
  requestsWith,
  resultsIn,
  delegate,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { sessionTaskPlugin } from "../../fixtures/session-task-plugin";

describe.each(ENGINES)("child agents on %s", { timeout: 120_000 }, (engine) => {
  describe("agent-teams:spawn-creates-child", () => {
    it("returns the child's id, and the child runs its task", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "Check the logs for TASK-LOGS." })),
      );
      fixture.model.replyIn("TASK-LOGS", "The logs are clean.", ...SPARE_STEPS);

      const prompts = await run();

      const [result] = rootResults(prompts, 1);
      expect(JSON.parse(result!)).toEqual({
        conversation_id: expect.stringMatching(/^agent:/),
      });
      const child = promptWith(prompts, "TASK-LOGS");
      expect(messageTexts(child!).at(-1)).toBe(
        "<parent-agent-task>\nCheck the logs for TASK-LOGS.\n</parent-agent-task>",
      );
      expect(fixture.slackPosts(THREAD_TS)[0]).toBe("Started.");
    });
  });

  describe("agent-teams:spawn-root-location-visibility", () => {
    it("gives a Slack root's child no Slack facts in its runtime context", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "Check TASK-ROOT-SLACK." })),
      );
      fixture.model.replyIn("TASK-ROOT-SLACK", "Checked.", ...SPARE_STEPS);

      const prompts = await run();

      const root = promptWith(prompts, PERSON_TEXT);
      const child = promptWith(prompts, "TASK-ROOT-SLACK");
      const runtime = (prompt: AgentPrompt | undefined) =>
        messageTexts(prompt!)
          .join("\n")
          .match(/<runtime>\n[\s\S]*?<\/runtime>/)?.[0];
      // Main's Slack Turn writes the Slack facts. A child runs outside it.
      expect(runtime(root)).toContain("- slack.conversation.type:");
      expect(runtime(child)).toBe(
        "<runtime>\n- sandbox.workspace_root: /vercel/sandbox\n</runtime>",
      );
    });
  });

  describe("agent-teams:child-no-memory-capture", () => {
    it("runs session tasks for the parent's Turns, not the child's", async () => {
      const { plugin, runs } = sessionTaskPlugin();
      const { fixture, run } = await delegate(
        { engine, plugins: [plugin] },
        calls(startAgent({ task: "Check the logs for TASK-QUIET." })),
      );
      fixture.model.replyIn(
        "TASK-QUIET",
        "The logs are clean.",
        ...SPARE_STEPS,
      );

      const prompts = await run();

      const [result] = rootResults(prompts, 1);
      const child = JSON.parse(result!).conversation_id;
      expect(promptWith(prompts, "TASK-QUIET")).toBeDefined();
      const ran = new Set(runs.map((each) => each.conversationId));
      expect(ran).toEqual(new Set([fixture.conversationId(THREAD_TS)]));
      expect(ran).not.toContain(child);
    });
  });

  describe("agent-teams:spawn-agent-type", () => {
    it("puts the agent type's instructions before the task", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "Find TASK-EXPLORE.", agent_type: "explore" }),
        ),
      );
      fixture.model.replyIn("TASK-EXPLORE", "Found it.", ...SPARE_STEPS);

      const child = promptWith(await run(), "TASK-EXPLORE");

      expect(messageTexts(child!).at(-1)).toMatch(
        /^<parent-agent-task>\nYou are an explore agent\. [^\n]+\n\nFind TASK-EXPLORE\.\n<\/parent-agent-task>$/,
      );
    });
  });

  describe("agent-teams:spawn-name-in-use", () => {
    it("refuses a second child with a name that a child has", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "First TASK-NAMED.", name: "logs" }),
          startAgent({ task: "Second TASK-SECOND.", name: "logs" }),
        ),
      );
      fixture.model.replyIn("TASK-NAMED", "Done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-SECOND", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      // The calls run at the same time, so either one can take the name.
      expect(rootResults(prompts, 1)).toContain(
        'A child agent named "logs" already exists. Use messageAgent to give it more work, or choose a different name.',
      );
      expect(
        [
          promptWith(prompts, "TASK-NAMED"),
          promptWith(prompts, "TASK-SECOND"),
        ].filter(Boolean),
      ).toHaveLength(1);
    });
  });

  describe("agent-teams:spawn-name-parent-reserved", () => {
    it('refuses the name "parent"', async () => {
      const { run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-PARENT.", name: "parent" })),
      );

      const prompts = await run();

      expect(rootResults(prompts, 1)).toEqual([
        'Invalid tool arguments: name: "parent" is reserved',
      ]);
      expect(promptWith(prompts, "TASK-PARENT")).toBeUndefined();
    });
  });

  describe("agent-teams:spawn-fresh-unnamed", () => {
    it("starts each unnamed child as a new Conversation with no history", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "One TASK-ONE." }),
          startAgent({ task: "Two TASK-TWO." }),
        ),
      );
      fixture.model.replyIn("TASK-ONE", "One done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-TWO", "Two done.", ...SPARE_STEPS);

      const prompts = await run();

      const ids = rootResults(prompts, 1).map(
        (result) => JSON.parse(result).conversation_id,
      );
      expect(new Set(ids).size).toBe(2);
      for (const task of ["TASK-ONE", "TASK-TWO"]) {
        const texts = messageTexts(promptWith(prompts, task)!);
        // The Turn context, then the task: nothing from the parent.
        expect(texts).toHaveLength(2);
        expect(texts.join()).not.toContain(PERSON_TEXT);
      }
    });
  });

  describe("agent-teams:spawn-fork-history", () => {
    it("starts a fork with its parent's history at the spawn call", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(listAgents),
        calls(startAgent({ task: "TASK-FORK.", fork: true }), listAgents),
      );
      fixture.model.replyIn("TASK-FORK", "FORK-DONE", ...SPARE_STEPS);

      await run();
      // A result waits out the Event window.
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      const child = promptWith(prompts, "TASK-FORK")!;
      const texts = messageTexts(child);
      expect(texts.join()).toContain(PERSON_TEXT);
      expect(texts.some((text) => text.includes(FORK_INSTRUCTIONS))).toBe(true);
      // The fork sends its parent's tools and system prompt, so it reads the
      // parent's prompt cache.
      const parent = prompts.find(
        (prompt) =>
          prompt !== child &&
          JSON.stringify(prompt.messages).includes('"name":"startAgent"'),
      )!;
      expect(child.tools).toEqual(parent.tools);
      expect(child.system).toBe(parent.system);
      const calledTools = child.messages.flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.flatMap((block) =>
              block["type"] === "tool_use" ? [String(block["name"])] : [],
            )
          : [],
      );
      const parentCallResults = child.messages.flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.flatMap((block) =>
              block["type"] === "tool_result" &&
              JSON.stringify(block).includes("Your parent made this call")
                ? [block]
                : [],
            )
          : [],
      );
      // Core stores the calling message before its tool batch runs, so the
      // fork reads it, with a result for each of its calls. Main stores a
      // step only after its tool batch, so the fork ends at the last
      // complete tool round.
      const readsCallingMessage = engine === "core";
      expect(calledTools).toEqual(
        readsCallingMessage
          ? ["executeTool", "startAgent", "executeTool"]
          : ["executeTool"],
      );
      expect(parentCallResults).toHaveLength(readsCallingMessage ? 2 : 0);
      // The child's Turn finishes, and its result reaches the parent.
      const result = promptWith(prompts, "FORK-DONE\n</agent-result>");
      expect(messageTexts(result!).at(-1)).toMatch(
        /^<agent-result conversation_id="agent:[^"]+" [^>]*status="done"/,
      );
    });
  });

  describe("agent-teams:spawn-kind-default-task", () => {
    it('starts a Task unless kind is "thread"', async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "TASK-DEFAULT.", title: "Default" }),
          startAgent({ task: "TASK-THREAD.", title: "Thread", kind: "thread" }),
        ),
        calls(listAgents),
      );
      fixture.model.replyIn("TASK-DEFAULT", "Done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-THREAD", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      const [listing] = rootResults(prompts, 2);
      const kinds = Object.fromEntries(
        JSON.parse(listing!).agents.map(
          (agent: { title: string; kind: string }) => [agent.title, agent.kind],
        ),
      );
      expect(kinds).toEqual({ Default: "task", Thread: "thread" });
    });
  });

  describe("agent-teams:listagents-team", () => {
    it("lists a root's children, and a child's parent and siblings", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(
          startAgent({ task: "TASK-LISTER.", title: "Lister", name: "lister" }),
          startAgent({ task: "TASK-SIBLING.", title: "Sibling" }),
        ),
        calls(listAgents),
      );
      fixture.model.replyIn(
        "TASK-LISTER",
        calls(listAgents),
        "Listed.",
        ...SPARE_STEPS,
      );
      fixture.model.replyIn("TASK-SIBLING", "Done.", ...SPARE_STEPS);

      const prompts = await run();

      const ids = rootResults(prompts, 1).map(
        (result) => JSON.parse(result).conversation_id,
      );
      const [rootListing] = rootResults(prompts, 2);
      expect(JSON.parse(rootListing!).agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            relation: "child",
            conversation_id: ids[0],
            name: "lister",
            kind: "task",
            title: "Lister",
            status: expect.any(String),
          }),
          expect.objectContaining({
            relation: "child",
            conversation_id: ids[1],
            title: "Sibling",
          }),
        ]),
      );
      const lister = prompts.find(
        (prompt) =>
          promptWith([prompt], "TASK-LISTER") &&
          toolResults(prompt).length === 1,
      );
      const relations = JSON.parse(toolResults(lister)[0]!).agents.map(
        (agent: { relation: string }) => agent.relation,
      );
      expect(relations.sort()).toEqual(["parent", "self", "sibling"]);
    });
  });

  describe("agent-teams:message-child-started-or-queued", () => {
    it("queues a message to a busy child, and starts an idle one", async () => {
      const busy = heldReply("Busy done.");
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-BUSY.", name: "busy" })),
        calls(messageAgent("busy", "MORE-BUSY")),
        // The busy child answers only after the root's message.
        {
          text: () => {
            busy.release();
            return "Queued.";
          },
        },
      );
      // Later requests of the child hold its earlier texts, so the newest
      // text routes first.
      fixture.model.replyIn("AGAIN-BUSY", "Again done.", ...SPARE_STEPS);
      fixture.model.replyIn("MORE-BUSY", "More done.", ...SPARE_STEPS);
      fixture.model.replyIn("TASK-BUSY", busy.step, ...SPARE_STEPS);
      fixture.model.replyIn(
        "FOLLOW-UP",
        calls(messageAgent("busy", "AGAIN-BUSY")),
        "Sent.",
        ...SPARE_STEPS,
      );

      const prompts = await run();
      await fixture.mention({
        text: "FOLLOW-UP",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [queued] = rootResults(prompts, 2);
      const [started] = resultsIn(fixture.model.agentPrompts(), "FOLLOW-UP");
      const childId = JSON.parse(rootResults(prompts, 1)[0]!).conversation_id;
      expect(JSON.parse(queued!)).toEqual({
        conversation_id: childId,
        delivery: "queued",
      });
      expect(JSON.parse(started!)).toEqual({
        conversation_id: childId,
        delivery: "started",
      });
      const again = promptWith(fixture.model.agentPrompts(), "AGAIN-BUSY");
      // The message continues the child's history.
      expect(messageTexts(again!).join()).toContain("TASK-BUSY");
    });
  });

  describe("agent-teams:message-to-parent", () => {
    it("adds the child's message to its parent, and the child goes on", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-REPORTER.", name: "reporter" })),
      );
      fixture.model.replyIn(
        "TASK-REPORTER",
        calls(messageAgent("parent", "HALFWAY-NOTE")),
        "Reporter done.",
        ...SPARE_STEPS,
      );

      const prompts = await run();
      // The note and the child's result reach the parent as one batch of two
      // Events, and each extra Event lengthens the Event window.
      await fixture.advanceTime(
        (DEFAULT_EVENT_WAIT_MS + EVENT_WAIT_PER_EXTRA_MESSAGE_MS) / 1000,
      );
      await fixture.drain();

      const [sent] = resultsIn(prompts, "TASK-REPORTER");
      expect(JSON.parse(sent!)).toEqual({
        conversation_id: fixture.conversationId(THREAD_TS),
        delivery: "queued",
      });
      const note = promptWith(prompts, "HALFWAY-NOTE\n</agent-message>");
      expect(messageTexts(note!).join()).toMatch(
        /<agent-message conversation_id="agent:[^"]+" name="reporter" source="child_agent"/,
      );
    });
  });

  describe("agent-teams:message-unknown-target", () => {
    it("refuses a target that is no agent this one can reach", async () => {
      const { run } = await delegate(
        engine,
        calls(messageAgent("nobody", "Hello.")),
      );

      expect(rootResults(await run(), 1)).toEqual([
        '"nobody" is not "parent", a child agent of this conversation, or a top-level agent that you can message. Use listAgents to find an agent.',
      ]);
    });
  });

  describe("agent-teams:message-text-limit", () => {
    it("refuses text over 8,000 characters", async () => {
      const { run } = await delegate(
        engine,
        calls(messageAgent("parent", "x".repeat(8_001))),
      );

      // Each engine words the input error its own way.
      expect(rootResults(await run(), 1)[0]).toMatch(/\btext: .*\b8000\b/);
    });
  });

  describe("agent-teams:message-root-has-no-parent", () => {
    it('refuses "parent" from a root', async () => {
      const { run } = await delegate(
        engine,
        calls(messageAgent("parent", "Hello.")),
      );

      expect(rootResults(await run(), 1)).toEqual([
        "This conversation has no parent agent. Use listAgents to find an agent.",
      ]);
    });
  });

  describe("agent-teams:spawn-depth-zero-no-tool", () => {
    it("gives a child messageAgent and no startAgent", async () => {
      const { fixture, run } = await delegate(
        { engine, limits: { maxAgentDepth: 0 } },
        calls(startAgent({ task: "TASK-SHALLOW." })),
      );
      fixture.model.replyIn("TASK-SHALLOW", "Shallow done.", ...SPARE_STEPS);

      const prompts = await run();

      const names = (prompt: AgentPrompt | undefined) =>
        prompt?.tools.map(({ name }) => name) ?? [];
      expect(names(promptWith(prompts, PERSON_TEXT))).toEqual(
        expect.arrayContaining(["startAgent", "messageAgent"]),
      );
      const child = names(promptWith(prompts, "TASK-SHALLOW"));
      expect(child).toContain("messageAgent");
      expect(child).not.toContain("startAgent");
    });
  });

  describe("agent-teams:child-turn-tool-list", () => {
    it("gives a Task child the agent tools, noReply disabled, and no reply", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-TOOLS." })),
      );
      fixture.model.replyIn("TASK-TOOLS", "Tools done.", ...SPARE_STEPS);

      const child = promptWith(await run(), "TASK-TOOLS");

      const names = child!.tools.map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining(["startAgent", "messageAgent", "reportBlocked"]),
      );
      expect(names).not.toContain("reply");
      const disabled = messageTexts(child!)[0]!.match(
        /<disabled-tools>[\s\S]*<\/disabled-tools>/,
      )?.[0];
      for (const tool of [
        "noReply",
        "askUserQuestion",
        "searchInboxItems",
        "updateInboxItem",
      ]) {
        expect(disabled).toContain(`\`${tool}\``);
      }
    });
  });

  describe("agent-teams:top-level-message-delivery", () => {
    it("adds the message to the other root as the Event system Actor", async () => {
      const fixture = await createEngineFixture({ engine });
      const other = fixture.conversationId("1712345.000900");
      fixture.model.replyIn("OTHER-ROOT", "Waiting.", ...SPARE_STEPS);
      fixture.model.replyIn(
        PERSON_TEXT,
        calls(messageAgent(other, "CROSS-NOTE")),
        "Sent.",
        ...SPARE_STEPS,
      );
      await fixture.mention({ text: "OTHER-ROOT", ts: "1712345.000900" });
      await fixture.drain();

      await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(JSON.parse(resultsIn(prompts, PERSON_TEXT)[0]!)).toEqual({
        conversation_id: other,
        delivery: "queued",
      });
      const note = promptWith(prompts, "CROSS-NOTE\n</agent-message>");
      expect(messageTexts(note!).join()).toContain(
        `<agent-message conversation_id="${fixture.conversationId(THREAD_TS)}" source="top_level_agent">`,
      );
      expect(messageTexts(note!).join()).toContain("OTHER-ROOT");

      // Each transcript names the other root. The target also names the
      // person whose Turn sent the message, though it does not act as them.
      const sender = fixture.conversationId(THREAD_TS);
      const peersOf = async (conversationId: string) =>
        conversationDetailReportSchema
          .parse(
            await (
              await fixture.dashboardRequest(
                "testuser@example.com",
                `/api/conversations/${encodeURIComponent(conversationId)}`,
              )
            ).json(),
          )
          .events.flatMap((event) => event.agentMessagePeers ?? []);
      expect(await peersOf(other)).toEqual([
        {
          conversationId: sender,
          title: expect.any(String),
          actor: expect.objectContaining({
            email: "testuser@example.com",
            slackUserId: "U0TEST",
          }),
        },
      ]);
      expect(await peersOf(sender)).toEqual([
        {
          conversationId: other,
          title: expect.any(String),
        },
      ]);
    });
  });

  describe("agent-teams:top-level-message-access", () => {
    it("refuses a message to itself and from a child to another root", async () => {
      // The root's id follows the fixture's clock, so the fixture comes first.
      const fixture = await createEngineFixture({ engine });
      const rootId = fixture.conversationId(THREAD_TS);
      fixture.model.reply(
        calls(
          messageAgent(rootId, "SELF-NOTE"),
          startAgent({ task: "TASK-CROSS." }),
        ),
        "Started.",
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "TASK-CROSS",
        calls(messageAgent(rootId, "UP-NOTE")),
        "Cross done.",
        ...SPARE_STEPS,
      );

      await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
      await fixture.drain();
      const prompts = fixture.model.agentPrompts();

      expect(rootResults(prompts, 1)[0]).toBe(
        `"${rootId}" is this conversation. Use listAgents to find an agent.`,
      );
      expect(resultsIn(prompts, "TASK-CROSS")[0]).toBe(
        `"${rootId}" is not "parent" or a child agent of this conversation. Use listAgents to find an agent.`,
      );
    });
  });

  describe("agent-teams:stopagent-stops-tree", () => {
    it("stops a child and its children with no result, and refuses a non-child", async () => {
      // Each held step calls a tool, so a Turn that goes on asks again.
      const child = heldReply(calls(listAgents));
      const grandchild = heldReply(calls(listAgents));
      const stop = heldReply(calls(executeTool("stopAgent", resultChild)));
      void Promise.all([child.requested, grandchild.requested]).then(() =>
        stop.release(),
      );
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-STOP-CHILD." })),
        stop.step,
        calls(
          executeTool("stopAgent", resultChild),
          executeTool("stopAgent", () => ({ conversation_id: "agent:other" })),
        ),
        {
          text: () => {
            fixture.model.releaseHeld();
            return "Stopped.";
          },
        },
      );
      fixture.model.replyIn(
        "TASK-STOP-CHILD",
        calls(startAgent({ task: "TASK-STOP-GRANDCHILD." })),
        child.step,
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "TASK-STOP-GRANDCHILD",
        grandchild.step,
        ...SPARE_STEPS,
      );

      const prompts = await run();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const childId = JSON.parse(rootResults(prompts, 1)[0]!).conversation_id;
      expect(JSON.parse(rootResults(prompts, 2)[0]!)).toEqual({
        conversation_id: childId,
        stopped: true,
      });
      const [again, other] = rootResults(prompts, 3);
      expect(JSON.parse(again!)).toEqual({
        conversation_id: childId,
        stopped: false,
      });
      expect(other).toBe(
        "agent:other is not a child agent of this conversation. Use listAgents to find its conversation_id.",
      );
      // Neither stopped Turn takes another step, and neither sends a result.
      expect(requestsWith(prompts, "TASK-STOP-CHILD")).toBe(2);
      expect(requestsWith(prompts, "TASK-STOP-GRANDCHILD")).toBe(1);
      expect(requestsWith(prompts, "</agent-result>")).toBe(0);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Stopped."]);
    });
  });

  describe("agent-teams:archiveagent-idle-only", () => {
    it("archives a working child, stops it with no result, and keeps its time", async () => {
      const child = heldReply(calls(listAgents));
      const archive = heldReply(
        calls(executeTool("archiveAgent", resultChild)),
      );
      void child.requested.then(() => archive.release());
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-ARCHIVE-CHILD." })),
        archive.step,
        calls(
          executeTool("archiveAgent", resultChild),
          executeTool("archiveAgent", () => ({
            conversation_id: "agent:other",
          })),
        ),
        {
          text: () => {
            fixture.model.releaseHeld();
            return "Archived.";
          },
        },
      );
      fixture.model.replyIn("TASK-ARCHIVE-CHILD", child.step, ...SPARE_STEPS);

      const prompts = await run();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const childId = JSON.parse(rootResults(prompts, 1)[0]!).conversation_id;
      const archived = JSON.parse(rootResults(prompts, 2)[0]!);
      expect(archived).toEqual({
        conversation_id: childId,
        archived_at: expect.any(String),
      });
      const [again, other] = rootResults(prompts, 3);
      // An archived child keeps its time.
      expect(JSON.parse(again!)).toEqual(archived);
      expect(other).toBe(
        "agent:other is not a child agent of this conversation. Use listAgents to find its conversation_id.",
      );
      expect(requestsWith(prompts, "TASK-ARCHIVE-CHILD")).toBe(1);
      expect(requestsWith(prompts, "</agent-result>")).toBe(0);
    });
  });

  describe("agent-teams:archiveagent-apply-to-children", () => {
    it("archives a child with its children only when asked to", async () => {
      // The child waits too, so no activity of its own races the archive.
      const child = heldReply("Child done.");
      const grandchild = heldReply(calls(listAgents));
      const archive = heldReply(
        calls(executeTool("archiveAgent", resultChild)),
      );
      void Promise.all([child.requested, grandchild.requested]).then(() =>
        archive.release(),
      );
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-TREE-CHILD." })),
        archive.step,
        calls(
          executeTool("archiveAgent", () => ({
            ...resultChild(rootPrompts(fixture.model.agentPrompts())[1]!),
            apply_to_children: true,
          })),
        ),
        {
          text: () => {
            fixture.model.releaseHeld();
            return "Archived.";
          },
        },
      );
      fixture.model.replyIn(
        "TASK-TREE-CHILD",
        calls(startAgent({ task: "TASK-TREE-GRANDCHILD." })),
        child.step,
        ...SPARE_STEPS,
      );
      fixture.model.replyIn(
        "TASK-TREE-GRANDCHILD",
        grandchild.step,
        ...SPARE_STEPS,
      );

      const all = await run();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const childId = JSON.parse(rootResults(all, 1)[0]!).conversation_id;
      expect(rootResults(all, 2)[0]).toBe(
        `${childId} has 1 child conversation(s) that are not archived. Pass apply_to_children to archive them too.`,
      );
      expect(JSON.parse(rootResults(all, 3)[0]!)).toEqual({
        conversation_id: childId,
        archived_at: expect.any(String),
      });
      // The archive stops the child's and the grandchild's Turns.
      expect(requestsWith(all, "TASK-TREE-CHILD")).toBe(2);
      expect(requestsWith(all, "TASK-TREE-GRANDCHILD")).toBe(1);
    });
  });
});
