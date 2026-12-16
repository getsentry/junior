import { describe, expect, it } from "vitest";
import { makeSpaceRoot } from "@/spaces/space-root";
import { useAppContext } from "../../fixtures/app-context";
import { signedInViewer } from "../../fixtures/user";
import {
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

// Sandbox tools on both engines. The fixture's Sandbox is a temp directory
// on this host, so each tool really reads and writes files.

const testApp = useAppContext();
const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const LATER_TS = "1712345.000300";
const NOTES = "/vercel/sandbox/notes.txt";
const REPO = "/vercel/sandbox/repos/demo";
const AGENTS_HEADER = `# AGENTS.md instructions for ${REPO}`;

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

function toolResults(prompts: readonly AgentPrompt[]): unknown[] {
  return prompts.flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) => {
      if (block["type"] !== "tool_result") return [];
      const text = String(block["content"]);
      return [block["is_error"] ? { error: text } : JSON.parse(text)];
    });
  });
}

function writeAgents(text: string): AgentStep {
  return call("bash", {
    command: `mkdir -p ${REPO} && cd ${REPO} && git init -q && printf '%s' '${text}' > AGENTS.md`,
  });
}

function agentsBlocks(prompt: AgentPrompt | undefined): string[] {
  return (prompt ? messageTexts(prompt) : []).filter((text) =>
    text.startsWith("# AGENTS.md instructions"),
  );
}

describe.each(ENGINES)("sandbox tools on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:read-write-edit-file", () => {
    it("writes, edits and reads a file, and fails an edit that does not match once", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("writeFile", { path: NOTES, content: "alpha\nbeta\nomega\n" }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "beta", new_text: "gamma" }],
        }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "missing", new_text: "x" }],
        }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "a", new_text: "b" }],
        }),
        call("readFile", { path: NOTES, offset: 2, limit: 1 }),
        "Done.",
      );

      await fixture.mention({ text: "Update the notes.", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        { bytes_written: 17, path: NOTES, target: NOTES },
        {
          diff: " 1 alpha\n-2 beta\n+2 gamma\n 3 omega",
          first_changed_line: 2,
          path: NOTES,
          replacements: 1,
          target: NOTES,
          truncated: false,
        },
        {
          error: `Could not find edits[0] in ${NOTES}. old_text must match exactly including whitespace and newlines.`,
        },
        {
          error: expect.stringMatching(
            /^Found \d+ occurrences of edits\[0\] in \/vercel\/sandbox\/notes\.txt\. Each old_text must be unique\./,
          ),
        },
        expect.objectContaining({
          content: "gamma",
          start_line: 2,
          end_line: 2,
          truncated: true,
        }),
      ]);
      expect(String(await fixture.sandbox.readFile(NOTES))).toBe(
        "alpha\ngamma\nomega\n",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
    });
  });

  describe("tools-guardian:sandbox-lazy-boot", () => {
    it("makes no Sandbox for a Turn without sandbox tools, and keeps the first one for later Turns", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        "Hello.",
        call("writeFile", { path: NOTES, content: "kept\n" }),
        "Wrote it.",
        call("readFile", { path: NOTES }),
        "Read it.",
      );

      await fixture.mention({ text: "Say hello.", ts: THREAD_TS });
      await fixture.drain();
      expect(fixture.sandbox.created()).toBe(0);

      await fixture.mention({
        text: "Write the notes.",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({
        text: "Read the notes.",
        ts: "1712345.000300",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.sandbox.created()).toBe(1);
      expect(toolResults(fixture.model.agentPrompts()).at(-1)).toMatchObject({
        content: "kept\n",
      });
    });

    it("does not open a saved Sandbox when the Thread becomes a Lead", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("writeFile", { path: NOTES, content: "kept\n" }),
        "Wrote it.",
        call("reply", { text: "Good morning." }),
      );
      await fixture.mention({ text: "Write the notes.", ts: THREAD_TS });
      await fixture.drain();
      expect(fixture.sandbox.created()).toBe(1);
      const resumed = fixture.sandbox.resumed();
      const creator = await signedInViewer(testApp(), "ada@example.com");
      expect(
        await makeSpaceRoot(testApp(), {
          conversationId: fixture.conversationId(THREAD_TS),
          creatorUserId: creator.id,
          name: "Notes",
          kind: "lead",
        }),
      ).toBeDefined();
      await fixture.mention({
        text: "Good morning.",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "Wrote it.",
        "Good morning.",
      ]);
      expect(fixture.sandbox.created()).toBe(1);
      expect(fixture.sandbox.resumed()).toBe(resumed);
    });

    it("keeps the Sandbox of a Turn that fails after its first sandbox call", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("writeFile", { path: NOTES, content: "kept\n" }),
        { text: "", error: { status: 400, message: "Bad request" } },
        call("readFile", { path: NOTES }),
        "Read it.",
      );

      await fixture.mention({ text: "Write the notes.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "Read the notes.",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(fixture.sandbox.created()).toBe(1);
      expect(toolResults(fixture.model.agentPrompts()).at(-1)).toMatchObject({
        content: "kept\n",
      });
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Read it.");
    });
  });

  describe("tools-guardian:sandbox-shared-across-engines", () => {
    it("reopens one Sandbox when the deploy flips the engine and back", async () => {
      const fixture = await createEngineFixture({ engine, flippable: true });
      fixture.model.reply(
        call("bash", { command: `printf 'first\\n' > ${NOTES}` }),
        "Wrote it.",
        call("bash", { command: `printf 'second\\n' >> ${NOTES}` }),
        "Added it.",
        call("readFile", { path: NOTES }),
        "Read it.",
      );
      const turn = async (text: string, ts: string) => {
        await fixture.mention(
          ts === THREAD_TS ? { text, ts } : { text, ts, threadTs: THREAD_TS },
        );
        await fixture.drain();
      };

      await turn("Write the notes.", THREAD_TS);
      fixture.flipEngine();
      await turn("Add to the notes.", NEXT_TS);
      fixture.flipEngine();
      await turn("Read the notes.", LATER_TS);

      expect(
        await fixture.turnInputs(fixture.conversationId(THREAD_TS)),
      ).toHaveLength(engine === "main" ? 1 : 2);
      expect(fixture.sandbox.created()).toBe(1);
      expect(toolResults(fixture.model.agentPrompts()).at(-1)).toMatchObject({
        content: "first\nsecond\n",
      });
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "Wrote it.",
        "Added it.",
        "Read it.",
      ]);
    });
  });

  describe("tools-guardian:load-skill-no-sandbox", () => {
    it("loads a skill and replays it in a later Turn with no Sandbox", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("loadSkill", { skill_name: "jr-rpc" }),
        "Loaded.",
        "Still here.",
      );

      await fixture.mention({ text: "Load jr-rpc.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "Anything else?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        expect.not.objectContaining({ error: expect.anything() }),
      ]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Loaded.", "Still here."]);
      expect(fixture.sandbox.created()).toBe(0);
    });
  });

  describe("model-prompt:agents-md-context", () => {
    it("adds AGENTS.md after the sandbox call that makes it, once across Turns, and again when it changes or goes", async () => {
      const fixture = await createEngineFixture({ engine });
      const turn = async (text: string, ts: string) => {
        await fixture.mention(
          ts === THREAD_TS ? { text, ts } : { text, ts, threadTs: THREAD_TS },
        );
        await fixture.drain();
        return fixture.model.agentPrompts().at(-1);
      };
      fixture.model.reply(
        writeAgents("Use pnpm."),
        "Set up.",
        "Noted.",
        writeAgents("Use yarn."),
        "Changed.",
        call("bash", { command: `rm -rf ${REPO}` }),
        "Removed.",
        "Done.",
      );
      const original = `${AGENTS_HEADER}\n\n<INSTRUCTIONS>\nUse pnpm.\n</INSTRUCTIONS>`;

      const setUp = await turn("Set up the repository.", THREAD_TS);
      expect(agentsBlocks(setUp)).toEqual([original]);
      expect(JSON.stringify(toolResults([setUp!]))).not.toContain(
        AGENTS_HEADER,
      );

      expect(agentsBlocks(await turn("Anything new?", NEXT_TS))).toEqual([
        original,
      ]);

      const changed = agentsBlocks(
        await turn("Switch to yarn.", "1712345.000300"),
      );
      expect(changed).toHaveLength(2);
      expect(changed[1]).toContain(
        "These AGENTS.md instructions replace all previously provided AGENTS.md instructions.",
      );
      expect(changed[1]).toContain("Use yarn.");

      const removed = agentsBlocks(
        await turn("Delete the repository.", "1712345.000400"),
      );
      expect(removed).toHaveLength(3);
      expect(removed[2]).toContain(
        "The previously provided AGENTS.md instructions no longer apply.",
      );

      expect(
        agentsBlocks(await turn("Anything left?", "1712345.000500")),
      ).toHaveLength(3);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Done.");
    });

    it("says AGENTS.md no longer applies after the first tool call of a Turn that finds the repository gone", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        writeAgents("Use pnpm."),
        "Set up.",
        call("bash", { command: "ls" }),
        "Done.",
      );
      await fixture.mention({ text: "Set up the repository.", ts: THREAD_TS });
      await fixture.drain();

      await fixture.sandbox.removePath(REPO);
      await fixture.mention({
        text: "What is there now?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [start, afterCall] = fixture.model.agentPrompts().slice(-2);
      expect(agentsBlocks(start)).toHaveLength(1);
      const blocks = agentsBlocks(afterCall);
      expect(blocks).toHaveLength(2);
      expect(blocks[1]).toContain(
        "The previously provided AGENTS.md instructions no longer apply.",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Set up.", "Done."]);
    });

    it("keeps the AGENTS.md copy and replies when the Sandbox cannot resume", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(writeAgents("Use pnpm."), "Set up.", "Still here.");
      await fixture.mention({ text: "Set up the repository.", ts: THREAD_TS });
      await fixture.drain();

      fixture.sandbox.failResumes(new Error("Sandbox resume failed"));
      await fixture.mention({
        text: "Anything new?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(agentsBlocks(fixture.model.agentPrompts().at(-1))).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Set up.", "Still here."]);
    });

    it("says AGENTS.md no longer applies in the Turn after a text-only reply that finds the repository gone", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        writeAgents("Use pnpm."),
        "Set up.",
        "Nothing changed.",
        "Noted.",
      );
      await fixture.mention({ text: "Set up the repository.", ts: THREAD_TS });
      await fixture.drain();

      await fixture.sandbox.removePath(REPO);
      await fixture.mention({
        text: "Anything new?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({
        text: "And now?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [textOnly, next] = fixture.model.agentPrompts().slice(-2);
      expect(agentsBlocks(textOnly)).toHaveLength(1);
      const blocks = agentsBlocks(next);
      expect(blocks).toHaveLength(2);
      expect(blocks[1]).toContain(
        "The previously provided AGENTS.md instructions no longer apply.",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "Set up.",
        "Nothing changed.",
        "Noted.",
      ]);
    });
  });
});
