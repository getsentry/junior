// The prompt mode and the sender fact of a child Thread's Turns on each
// engine, compared with its root's Turn.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { juniorConversations } from "@/db/schema";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const testApp = useAppContext();
const THREAD_TS = "1712345.000100";
const TASK = "Check <CI> & report.";

const hasText = (prompt: AgentPrompt, text: string) =>
  messageTexts(prompt).some((each) => each.includes(text));

/**
 * A root Turn that starts a Thread, the Thread's Turn for its task, and a
 * person's Turn in the Thread.
 */
async function threadTurns(engine: Engine) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(
    {
      text: "",
      toolCalls: [
        {
          name: "startAgent",
          arguments: { task: TASK, name: "ci", kind: "thread" },
        },
      ],
    },
    "Started.",
  );
  fixture.model.replyIn("<parent-agent-task>", "CI is green.");
  fixture.model.replyIn("rerun it please", "Rerunning.");
  await fixture.mention({ text: "check ci in a thread", ts: THREAD_TS });
  await fixture.drain();
  const [thread] = await testApp()
    .sql.db()
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(
      eq(
        juniorConversations.parentConversationId,
        fixture.conversationId(THREAD_TS),
      ),
    );
  // Thread participation follows the root.
  await fixture.webJoin(fixture.conversationId(THREAD_TS));
  await fixture.webMessage({
    text: "rerun it please",
    conversationId: thread!.id,
  });
  await fixture.drain();
  const prompts = fixture.model.agentPrompts();
  return {
    root: prompts[0]!,
    agentTurn: prompts.find((prompt) =>
      hasText(prompt, "<parent-agent-task>"),
    )!,
    personTurn: prompts.find((prompt) => hasText(prompt, "rerun it please"))!,
  };
}

const turnInput = (prompt: AgentPrompt) =>
  messageTexts(prompt)
    .flatMap(
      (text) => text.match(/<turn-input>\n[^\n]*\n<\/turn-input>/g) ?? [],
    )
    .at(-1);

describe.each(ENGINES)("Prompt modes on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:prompt-mode-per-conversation-kind", () => {
    it("gives a Thread the thread mode for every sender, and its root the conversation mode", async () => {
      const { root, agentTurn, personTurn } = await threadTurns(engine);

      expect(root.system).not.toContain("<thread-turns>");
      expect(agentTurn.system).toContain("<thread-turns>");
      expect(agentTurn.system).toContain('<child-agent-run for="agent">');
      expect(personTurn.system).toBe(agentTurn.system);
    });
  });

  describe("model-prompt:turn-input-sender-fact", () => {
    it("says whether an agent or a person sent the Thread's input", async () => {
      const { root, agentTurn, personTurn } = await threadTurns(engine);

      expect(turnInput(root)).toBeUndefined();
      expect(turnInput(agentTurn)).toBe(
        "<turn-input>\nAn agent sent the input of this Turn.\n</turn-input>",
      );
      expect(turnInput(personTurn)).toBe(
        "<turn-input>\nA person sent the input of this Turn.\n</turn-input>",
      );
    });
  });

  describe("model-prompt:runtime-input-tags", () => {
    it("gives a parent's task as its own part, outside a current instruction", async () => {
      const { agentTurn } = await threadTurns(engine);

      expect(messageTexts(agentTurn).at(-1)).toBe(
        `<parent-agent-task>\n${TASK}\n</parent-agent-task>`,
      );
      expect(hasText(agentTurn, "<current-instruction")).toBe(false);
    });
  });
});
