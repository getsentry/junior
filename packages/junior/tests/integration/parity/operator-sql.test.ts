// The operator SQL tool on each engine: only an app that opts in lists it,
// never in a public Conversation, and it reads and writes the deployment's
// database, with SQL mistakes as tool errors.
import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";

const THREAD_TS = "1712345.000100";
const OPERATOR_TOOLS = { "operator-tools": true } as const;

const call = (args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: { tool_name: "runOperatorSql", arguments: args },
    },
  ],
});
// The model searches the tool catalog for the operator's tools.
const searchOperator = {
  text: "",
  toolCalls: [
    { name: "searchTools", arguments: { query: "", source: "operator" } },
  ],
};

/** The first tool result in the prompt's latest message. */
function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return block && { content: block["content"], isError: block["is_error"] };
}

/**
 * The catalog tools that a search of the operator source finds in a Turn in
 * a public channel and in one in a DM.
 */
async function listedTools(engine: Engine, optIn: boolean) {
  const fixture = await createEngineFixture({
    engine,
    ...(optIn ? { experimental: OPERATOR_TOOLS } : undefined),
  });
  fixture.model.reply(searchOperator, "Channel.", searchOperator, "Direct.");
  await fixture.mention({ text: "check the database", ts: THREAD_TS });
  await fixture.drain();
  await fixture.directMessage({ text: "check the database", ts: THREAD_TS });
  await fixture.drain();
  const [channel, direct] = fixture.model
    .agentPrompts()
    .filter((_prompt, index) => index % 2 === 1)
    .map((prompt) => String(firstResult(prompt)?.content));
  return { channel, direct };
}

describe.each(ENGINES)("operator SQL on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:public-conversation-hides-operator-sql", () => {
    it("lists runOperatorSql only when the app opts in, and never in a public channel", async () => {
      const off = await listedTools(engine, false);
      const on = await listedTools(engine, true);

      expect(off.direct).not.toContain("runOperatorSql");
      expect(on.direct).toContain("runOperatorSql");
      expect(on.channel).not.toContain("runOperatorSql");
    });

    it("reads and writes the deployment database and gives SQL mistakes as tool errors", async () => {
      const reviews = mockGuardianModel(["allow", "allow", "allow"]);
      const fixture = await createEngineFixture({
        engine,
        experimental: OPERATOR_TOOLS,
      });
      const conversationId = fixture.conversationId(THREAD_TS, "dm");
      fixture.model.reply(
        call({
          statement:
            "UPDATE junior_conversations SET title = $1 WHERE conversation_id = $2 RETURNING title",
          params: ["Operator title", conversationId],
        }),
        call({ statement: "SELECT generate_series(1, 5) AS n", row_limit: 2 }),
        call({ statement: "SELECT * FROM missing_table" }),
        "Done.",
      );

      await fixture.directMessage({
        text: "Rename this thread.",
        ts: THREAD_TS,
      });
      await fixture.drain();

      const results = fixture.model.agentPrompts().slice(1).map(firstResult);
      expect(reviews).toHaveLength(3);
      expect(JSON.parse(String(results[0]?.content))).toMatchObject({
        row_count: 1,
        rows: [{ title: "Operator title" }],
        truncated: false,
      });
      expect(JSON.parse(String(results[1]?.content))).toMatchObject({
        row_count: 5,
        rows: [{ n: 1 }, { n: 2 }],
        truncated: true,
      });
      expect(results[2]).toMatchObject({ isError: true });
      expect(String(results[2]?.content)).toContain("SQL error 42P01");
      expect((await fixture.conversationMetadata(conversationId))?.title).toBe(
        "Operator title",
      );
    });
  });
});
