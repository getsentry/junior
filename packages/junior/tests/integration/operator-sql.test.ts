import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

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
const searchOperator = {
  text: "",
  toolCalls: [
    { name: "searchTools", arguments: { query: "", source: "operator" } },
  ],
};

function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return block && { content: block["content"], isError: block["is_error"] };
}

async function listedTools(optIn: boolean) {
  const fixture = await createEngineFixture({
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

describe("operator SQL", { timeout: 60_000 }, () => {
  describe("tools-guardian:public-conversation-hides-operator-sql", () => {
    it("lists runOperatorSql only when the app opts in, and never in a public channel", async () => {
      const off = await listedTools(false);
      const on = await listedTools(true);

      expect(off.direct).not.toContain("runOperatorSql");
      expect(on.direct).toContain("runOperatorSql");
      expect(on.channel).not.toContain("runOperatorSql");
    });

    it("reads and writes the deployment database and gives SQL mistakes as tool errors", async () => {
      const reviews = mockGuardianModel(Array(5).fill("allow"));
      const fixture = await createEngineFixture({
        experimental: OPERATOR_TOOLS,
      });
      const threadId = fixture.threadId(THREAD_TS, "dm");
      fixture.model.reply(
        call({
          statement:
            "UPDATE junior_threads SET title = $1 WHERE thread_id = $2 RETURNING title",
          params: ["Operator title", threadId],
        }),
        call({ statement: "SELECT generate_series(1, 5) AS n", row_limit: 2 }),
        call({ statement: "SELECT * FROM missing_table" }),
        call({
          statement: "UPDATE junior_threads SET title = 'Twice'; SELECT 1",
        }),
        call({ statement: "SET application_name = 'operator_leak'" }),
        "Done.",
      );

      await fixture.directMessage({
        text: "Rename this thread.",
        ts: THREAD_TS,
      });
      await fixture.drain();

      const results = fixture.model.agentPrompts().slice(1).map(firstResult);
      expect(reviews).toHaveLength(5);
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
      expect(String(results[3]?.content)).toContain("SQL error 42601");
      expect(results[4]).toMatchObject({ isError: false });
      const [session] = await testApp().sql.query<{ name: string }>(
        "SELECT current_setting('application_name') AS name",
      );
      expect(session?.name).not.toBe("operator_leak");
      expect((await fixture.threadMetadata(threadId))?.title).toBe(
        "Operator title",
      );
    });
  });
});
