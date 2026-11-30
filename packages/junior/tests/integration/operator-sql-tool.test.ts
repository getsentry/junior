import { getAppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalSource } from "@sentry/junior-plugin-api";
import { closeDb, getConversationStore } from "@/chat/db";
import { createTools } from "@/chat/tool-support/create-tools";
import { createRunOperatorSqlTool } from "@/chat/tools/operator-sql";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { SUITE_EXPERIMENTAL } from "../fixtures/suite-experimental";
import { patchConfig } from "../fixtures/config";

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const CONVERSATION_ID = "local:operator:current";

function context(
  conversationPrivacy: ToolRuntimeContext["conversationPrivacy"],
): ToolRuntimeContext {
  return {
    app: getAppContext(),
    turnTools: rootTurnTools,
    conversationId: CONVERSATION_ID,
    conversationPrivacy,
    destination: { platform: "local", conversationId: CONVERSATION_ID },
    source: createLocalSource(CONVERSATION_ID),
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    workspace: {} as ToolRuntimeContext["workspace"],
  };
}

async function runSql(input: Record<string, unknown>): Promise<any> {
  const tool = createRunOperatorSqlTool(getAppContext());
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("runOperatorSql is missing");
  }
  return await tool.execute(tool.prepareArguments(input), {});
}

describe("operator SQL tool", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("exists only when the app opts in, and never in public Conversations", () => {
    const toolNames = (
      privacy: ToolRuntimeContext["conversationPrivacy"],
    ): string[] => Object.keys(createTools([], {}, context(privacy)));
    expect(toolNames("private")).not.toContain("runOperatorSql");

    patchConfig({
      experimental: { ...SUITE_EXPERIMENTAL, "operator-tools": true },
    });
    expect(toolNames("private")).toContain("runOperatorSql");
    expect(toolNames("public")).not.toContain("runOperatorSql");
  });

  it("reads and writes the deployment database and reports SQL mistakes", async () => {
    patchConfig({
      experimental: { ...SUITE_EXPERIMENTAL, "operator-tools": true },
    });
    await getConversationStore().recordActivity({
      conversationId: CONVERSATION_ID,
      destination: { platform: "local", conversationId: CONVERSATION_ID },
      nowMs: 1_000,
      source: "local",
      title: "Before",
      visibility: "private",
    });

    const updated = await runSql({
      statement:
        "UPDATE junior_conversations SET title = $1 WHERE conversation_id = $2 RETURNING title",
      params: ["After", CONVERSATION_ID],
    });
    expect(updated).toMatchObject({
      row_count: 1,
      rows: [{ title: "After" }],
      truncated: false,
    });

    const limited = await runSql({
      statement: "SELECT generate_series(1, 5) AS n",
      row_limit: 2,
    });
    expect(limited).toMatchObject({
      row_count: 5,
      rows: [{ n: 1 }, { n: 2 }],
      truncated: true,
    });

    const mistake = runSql({ statement: "SELECT * FROM missing_table" });
    await expect(mistake).rejects.toBeInstanceOf(ToolInputError);
    await expect(mistake).rejects.toThrow("SQL error 42P01");

    const statementList = runSql({
      statement: "UPDATE junior_conversations SET title = 'Twice'; SELECT 1",
    });
    await expect(statementList).rejects.toThrow("SQL error 42601");

    await runSql({ statement: "SET application_name = 'operator_leak'" });
    const [session] = await getAppContext().sql.query<{ name: string }>(
      "SELECT current_setting('application_name') AS name",
    );
    expect(session?.name).not.toBe("operator_leak");
    const [conversation] = await getAppContext().sql.query<{ title: string }>(
      "SELECT title FROM junior_conversations WHERE conversation_id = $1",
      [CONVERSATION_ID],
    );
    expect(conversation?.title).toBe("After");
  });
});
