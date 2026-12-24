import { Type } from "@sinclair/typebox";
import { beforeEach, describe, expect, it } from "vitest";
import { capabilityPool } from "@/chat/tool-runtime/capability-pool";
import {
  listCapabilities,
  searchCapabilities,
} from "@/chat/tool-runtime/catalog-search";
import { tool } from "@/chat/tool-support/definition";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { useAppContext } from "../../fixtures/app-context";
import { installGateway } from "../../fixtures/ai-gateway";

function catalog() {
  return {
    github_updateIssue: tool({
      description: "Update an issue.",
      source: { id: "github", description: "GitHub issues" },
      exposure: "deferred",
      inputSchema: Type.Object({ number: Type.Number() }),
    }),
  };
}

describe("searchTools over skills, tools, and MCP providers", () => {
  const testApp = useAppContext();
  let model: Awaited<ReturnType<typeof installGateway>>;

  beforeEach(async () => {
    model = await installGateway();
  });

  it("offers skills and MCP providers with the tools, and gives the schema to the first tool", async () => {
    const pool = capabilityPool({
      skills: [
        {
          name: "issue-triage",
          description: "Triage issues.",
          skillPath: "/skills/issue-triage",
        },
      ],
      catalogTools: catalog(),
      mcpProviders: [{ provider: "tracker", description: "Issue tracking" }],
    });
    const ids = listCapabilities(pool, null).map(({ id }) => id);
    model.decide({
      tool: {
        [`tool_${ids.indexOf("skill:issue-triage")}`]: 0.6,
        [`tool_${ids.indexOf("tool:github_updateIssue")}`]: 0.3,
        [`tool_${ids.indexOf("mcp:tracker")}`]: 0.1,
        none: 0,
      },
    });
    const { results } = await createSearchToolsTool(testApp(), pool, {
      owner: "none",
    }).execute!({ query: "triage issues" }, {});

    expect(results).toEqual([
      {
        id: "skill:issue-triage",
        execution_tool: "loadSkill",
        skill_name: "issue-triage",
        description: "Triage issues.",
      },
      expect.objectContaining({
        id: "tool:github_updateIssue",
        execution_tool: "executeTool",
        input_schema: expect.anything(),
      }),
      {
        id: "mcp:tracker",
        execution_tool: "searchMcpTools",
        provider: "tracker",
        description: "Issue tracking",
      },
    ]);
  });

  it("gives an entry in full when the history shows a cut result or an older description", async () => {
    const wiki = (description: string, history: string[] = []) =>
      createSearchToolsTool(
        testApp(),
        capabilityPool({
          skills: [],
          catalogTools: {},
          mcpProviders: [{ provider: "wiki", description }],
        }),
        { owner: "none" },
        {
          history: history.map((text, index) => ({
            role: "toolResult" as const,
            toolCallId: `call_${index}`,
            toolName: "searchTools",
            content: [{ type: "text" as const, text }],
            isError: false,
            timestamp: 0,
          })),
        },
      ).execute!({}, {});
    const shown = JSON.stringify(await wiki("Team docs"));

    expect((await wiki("Team docs", [shown])).results).toEqual([
      { id: "mcp:wiki", in_context: true },
    ]);
    for (const [description, text] of [
      ["Team docs", shown.slice(0, -20)],
      ["Team docs and notes", shown],
    ] as const) {
      expect((await wiki(description, [text])).results).toEqual([
        expect.objectContaining({ id: "mcp:wiki", description }),
      ]);
    }
  });

  it("finds the skills and the MCP provider of a plugin with its source", async () => {
    const pool = capabilityPool({
      skills: [
        {
          name: "issue-triage",
          description: "Triage issues.",
          skillPath: "/skills/issue-triage",
          pluginProvider: "github",
        },
        {
          name: "wiki-writing",
          description: "Write a wiki page.",
          skillPath: "/skills/wiki-writing",
          pluginProvider: "wiki",
        },
        {
          name: "house-style",
          description: "Write in the house style.",
          skillPath: "/skills/house-style",
        },
      ],
      catalogTools: catalog(),
      mcpProviders: [
        { provider: "github", description: "GitHub code search" },
        { provider: "wiki", description: "Team docs" },
      ],
    });
    const searchTools = createSearchToolsTool(testApp(), pool, {
      owner: "none",
    });
    const idsOf = async (source: string) => {
      const result = await searchTools.execute!({ source }, {});
      expect(result.total_eligible).toBe(result.results.length);
      return result.results.map(({ id }) => id).sort();
    };

    expect(await idsOf("github")).toEqual([
      "mcp:github",
      "skill:issue-triage",
      "tool:github_updateIssue",
    ]);
    expect(await idsOf("wiki")).toEqual(["mcp:wiki", "skill:wiki-writing"]);
    expect(await idsOf("skill")).toEqual([
      "skill:house-style",
      "skill:issue-triage",
      "skill:wiki-writing",
    ]);
  });

  it("keeps a sentence that names a skill, and ignores one that names a tool", () => {
    const skill = (name: string, description: string) => ({
      name,
      description,
      skillPath: `/skills/${name}`,
    });
    const entries = capabilityPool({
      skills: [
        skill("design", "Polish visual artifacts."),
        skill("page-review", "Critique the design of a landing page."),
        skill("customer-notes", "Not the github_updateIssue renewals."),
      ],
      catalogTools: catalog(),
      mcpProviders: [],
    });

    expect(searchCapabilities(entries, "landing page", null).matches).toEqual([
      "skill:page-review",
    ]);
    expect(searchCapabilities(entries, "renewals", null).matches).not.toContain(
      "skill:customer-notes",
    );
  });
});
