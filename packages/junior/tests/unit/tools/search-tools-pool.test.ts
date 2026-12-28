import { Type } from "@sinclair/typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilityPool } from "@/chat/tool-runtime/capability-pool";
import {
  listCapabilities,
  searchCapabilities,
} from "@/chat/tool-runtime/catalog-search";
import { tool } from "@/chat/tool-support/definition";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { mcpSchemaDisclosureKey } from "@/chat/tool-runtime/mcp-tool-summary";
import { createToolState } from "@/chat/tool-runtime/tool-state";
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
        execution_tool: "searchTools",
        source: "mcp:tracker",
        description: "Issue tracking",
      },
    ]);
  });

  it("leaves a direct skill out, because the prompt lists it", () => {
    const skill = { description: "Triage issues.", skillPath: "/skills" };

    expect(
      capabilityPool({
        skills: [
          { ...skill, name: "listed", exposure: "direct" },
          { ...skill, name: "marked", exposure: "deferred" },
          { ...skill, name: "unmarked" },
        ],
        catalogTools: {},
        mcpProviders: [],
      }).map(({ id }) => id),
    ).toEqual(["skill:marked", "skill:unmarked"]);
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

  it("says that nothing clearly fits when the closest results are in context", async () => {
    const pool = capabilityPool({
      skills: [],
      catalogTools: {},
      mcpProviders: [{ provider: "wiki", description: "Team docs" }],
    });
    const search = (history: string[]) =>
      createSearchToolsTool(
        testApp(),
        pool,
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
      );
    const shown = JSON.stringify(await search([]).execute!({}, {}));

    model.decide({ tool: { tool_0: 0.3, none: 0.7 } });
    const { results, note } = await search([shown]).execute!(
      { query: "book a flight" },
      {},
    );

    expect(results).toEqual([{ id: "mcp:wiki", in_context: true }]);
    expect(note).toContain("Nothing clearly fits this query");
    expect(note).toContain("An earlier searchTools result");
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

describe("searchTools in an MCP provider", () => {
  const testApp = useAppContext();
  let model: Awaited<ReturnType<typeof installGateway>>;

  beforeEach(async () => {
    model = await installGateway();
  });

  const providers = [
    { provider: "tracker", description: "Issue tracking" },
    { provider: "wiki", description: "Team docs" },
  ];
  const longDescription = `Create an issue. ${"Write a short title. ".repeat(20)}`;

  function trackerSearch({ signInPending = false } = {}) {
    const connected = new Set<string>();
    const manager = {
      activateProvider: vi.fn(async (provider: string) => {
        connected.add(provider);
        return true;
      }),
      getActiveToolCatalog: () =>
        connected.has("tracker")
          ? [
              {
                name: "mcp__tracker__create_issue",
                rawName: "create_issue",
                provider: "tracker",
                description: longDescription,
                parameters: Type.Object({ title: Type.String() }),
              },
              {
                name: "mcp__tracker__list_projects",
                rawName: "list_projects",
                provider: "tracker",
                description: "List projects.",
                parameters: Type.Object({}),
              },
            ]
          : [],
      getAvailableProviderCatalog: () => providers,
      isAuthorizationPending: () => signInPending,
    };
    const state = createToolState();
    const searchTools = createSearchToolsTool(
      testApp(),
      capabilityPool({
        skills: [],
        catalogTools: catalog(),
        mcpProviders: providers,
      }),
      { owner: "none" },
      { mcp: { manager, state } },
    );
    return { manager, searchTools, state };
  }

  it("connects the provider and returns its tools, the first with its full text and schema", async () => {
    const { manager, searchTools, state } = trackerSearch();
    model.decide({ tool: { tool_0: 0.8, tool_1: 0.2, none: 0 } });

    const result = await searchTools.execute!(
      { source: "mcp:tracker", query: "file a bug", intent: "file a bug" },
      {},
    );

    expect(manager.activateProvider).toHaveBeenCalledWith("tracker", {
      intent: "file a bug",
    });
    expect(result.results).toEqual([
      expect.objectContaining({
        id: "tool:mcp__tracker__create_issue",
        execution_tool: "executeTool",
        tool_name: "mcp__tracker__create_issue",
        description: longDescription,
        input_schema: expect.anything(),
      }),
      expect.objectContaining({
        tool_name: "mcp__tracker__list_projects",
        params: "No arguments.",
      }),
    ]);
    expect(
      state.getOperationResult(
        mcpSchemaDisclosureKey("mcp__tracker__create_issue"),
      ),
    ).toBe(true);
  });

  it("names the MCP providers in the source mcp, not in its description", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      capabilityPool({
        skills: [],
        catalogTools: catalog(),
        mcpProviders: [{ provider: "tracker", description: "Issue tracker" }],
      }),
      { owner: "none" },
    );

    expect(searchTools.description).toContain("- github: GitHub issues");
    expect(searchTools.description).toContain("- mcp: ");
    expect(searchTools.description).not.toContain("tracker");
    expect((await searchTools.execute!({ source: "mcp" }, {})).results).toEqual(
      [expect.objectContaining({ id: "mcp:tracker", source: "mcp:tracker" })],
    );
  });

  it("connects no provider and lists no provider tools when the search has no source", async () => {
    const { manager, searchTools } = trackerSearch();
    await searchTools.execute!({ source: "mcp:tracker", intent: "bugs" }, {});
    manager.activateProvider.mockClear();

    const { results } = await searchTools.execute!({}, {});

    expect(results.map(({ id }) => id)).toEqual([
      "tool:github_updateIssue",
      "mcp:tracker",
      "mcp:wiki",
    ]);

    expect(results).toContainEqual({
      id: "mcp:tracker",
      execution_tool: "searchTools",
      source: "mcp:tracker",
      description: "Issue tracking",
    });
    expect(manager.activateProvider).not.toHaveBeenCalled();
  });

  it("waits for a sign-in that the provider needs", async () => {
    const { searchTools } = trackerSearch({ signInPending: true });

    await expect(
      searchTools.execute!({ source: "mcp:tracker", intent: "file a bug" }, {}),
    ).rejects.toMatchObject({
      details: { mcp_auth_required: { provider: "tracker" } },
    });
  });

  it("requires an intent with a provider", () => {
    const { searchTools } = trackerSearch();

    expect(() =>
      searchTools.prepareArguments!({ source: "mcp:tracker" }),
    ).toThrow("Pass intent with an mcp: source.");
  });
});
