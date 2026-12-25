import { Type } from "@sinclair/typebox";
import { beforeEach, describe, expect, it } from "vitest";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import { useAppContext } from "../../fixtures/app-context";
import {
  modelCalls,
  modelRejected,
  setModelRules,
} from "../../fixtures/ai-emulator";
import { installGateway } from "../../fixtures/ai-gateway";
import {
  listCapabilities,
  searchCapabilities,
  summarizeModelVisibleDescription,
} from "@/chat/tool-runtime/catalog-search";
import { decisionTexts } from "@/chat/tool-runtime/catalog-search-decision";
import { capabilityPool } from "@/chat/tool-runtime/capability-pool";
import { tool, type AnyToolDefinition } from "@/chat/tool-support/definition";

const NO_COST = { owner: "none" } as const;

const labels = (results: { id: string }[]) =>
  results.map(({ id }) => id.replace("tool:", ""));

type Catalog = Record<string, AnyToolDefinition>;

function toolPool(catalogTools: Catalog) {
  return capabilityPool({ skills: [], catalogTools, mcpProviders: [] });
}

function toolAnswer(
  tools: Catalog,
  source: string | null,
  probabilities: Record<string, number>,
) {
  const names = listCapabilities(toolPool(tools), source).map(
    ({ name }) => name,
  );
  return {
    tool: Object.fromEntries(
      Object.entries(probabilities).map(([name, probability]) => [
        name === "none" ? name : `tool_${names.indexOf(name)}`,
        probability,
      ]),
    ),
  };
}

function catalog() {
  return {
    bash: tool({
      description: "Run a shell command.",
      inputSchema: Type.Object(
        {
          command: Type.String({
            minLength: 1,
            description: "Command to execute.",
          }),
        },
        { additionalProperties: false },
      ),
    }),
    agentDemo_lookupCustomer: tool({
      description:
        "Lookup customer health for account review.\n\nSecond paragraph with extra implementation detail.",
      promptSnippet:
        "Use for renewal risk triage before drafting an account plan.",
      promptGuidelines: [
        "Pass the customer identifier exactly as provided by the user.",
      ],
      identity: {
        id: "agent-demo.lookupCustomer",
        name: "lookupCustomer",
        plugin: "agent-demo",
      },
      source: {
        id: "agent-demo",
        description:
          "Agent demo tools for customer health and account planning.\n\nInternal registration details should not be rendered.",
      },
      exposure: "deferred",
      inputSchema: Type.Object(
        {
          customerId: Type.String({
            minLength: 1,
            description: "Customer identifier to inspect.",
          }),
        },
        { additionalProperties: false },
      ),
    }),
    memory_createMemory: tool({
      description: "Create long-term memory records for explicit requests.",
      identity: {
        id: "memory.createMemory",
        name: "createMemory",
        plugin: "memory",
      },
      source: {
        id: "memory",
        description: "Long-term Junior memory storage and recall",
      },
      exposure: "deferred",
      inputSchema: Type.Object(
        {
          candidate: Type.String({
            minLength: 1,
            description: "Memory candidate to store.",
          }),
        },
        { additionalProperties: false },
      ),
    }),
  };
}

function mixedCatalog() {
  const githubSource = {
    id: "github",
    description:
      "GitHub deployment, issue, pull request, release, and repository workflows via GitHub App",
  };
  const linearSource = {
    id: "linear",
    description: "Linear issue tracking via hosted MCP server",
  };
  const memorySource = {
    id: "memory",
    description: "Long-term Junior memory storage and recall",
  };
  const notionSource = {
    id: "notion",
    description: "Notion page search and summarization",
  };
  return {
    github_cloneRepository: tool({
      description:
        "Clone a GitHub repository into the sandbox as an ad-hoc checkout. The destination must not already exist. In the default Sandbox, a matching Workspace is a tool input error: call switchWorkspace instead, or pass allowAdHoc=true for an intentional ad-hoc checkout. Inside a Workspace, the clone proceeds and the result notes matching Workspaces.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String({
          description: 'Repository in "owner/name" format.',
        }),
        directory: Type.Optional(
          Type.String({ description: "Destination directory." }),
        ),
      }),
    }),
    github_commentOnIssue: tool({
      description:
        "Post a comment on a GitHub issue. Returns the comment id and URL.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        issue: Type.Integer({ description: "Issue number." }),
        body: Type.String({ description: "Comment text." }),
      }),
    }),
    github_commentOnPullRequest: tool({
      description:
        "Post a comment on a GitHub pull request, or reply in an inline review thread. Use it to answer a question asked in a pull request review or comment.",
      source: githubSource,
      exposure: "direct",
      inputSchema: Type.Object({
        repo: Type.String(),
        pull_request: Type.Integer({ description: "Pull request number." }),
        body: Type.String({ description: "Comment text." }),
      }),
    }),
    github_createIssue: tool({
      description: "Create a GitHub issue with a conversation footer.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        title: Type.String({ description: "Issue title." }),
      }),
    }),
    github_createPullRequest: tool({
      description: "Create a GitHub pull request with a conversation footer.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        title: Type.String({ description: "Pull request title." }),
      }),
    }),
    github_getPullRequest: tool({
      description:
        "Get a GitHub pull request and its current details for inspection.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        pull_request: Type.Integer({ description: "Pull request number." }),
      }),
    }),
    github_getRepository: tool({
      description: "Get a GitHub repository and its metadata.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({ repo: Type.String() }),
    }),
    github_updateIssue: tool({
      description: "Update an existing GitHub issue's title, body, or state.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        issue: Type.Integer({ description: "Issue number." }),
      }),
    }),
    github_updatePullRequest: tool({
      description:
        "Update an existing GitHub pull request's title, body, base branch, or state.",
      source: githubSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        repo: Type.String(),
        pull_request: Type.Integer({ description: "Pull request number." }),
      }),
    }),
    mcp__linear__create_issue: tool({
      description: "Create a new Linear issue.",
      source: linearSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        title: Type.String({ description: "Issue title." }),
        team: Type.String({ description: "Team name or ID." }),
      }),
    }),
    mcp__linear__create_issue_label: tool({
      description: "Create a new Linear issue label.",
      source: linearSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        name: Type.String({ description: "Label name." }),
      }),
    }),
    mcp__linear__get_issue: tool({
      description: "Retrieve detailed information about a Linear issue by ID.",
      source: linearSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        id: Type.String({ description: "Issue ID or identifier." }),
      }),
    }),
    memory_createMemory: tool({
      description: "Store an explicit long-term memory.",
      source: memorySource,
      exposure: "deferred",
      inputSchema: Type.Object({
        content: Type.String({ description: "Memory content." }),
      }),
    }),
    memory_searchMemories: tool({
      description: "Search active memories visible in the current context.",
      source: memorySource,
      exposure: "deferred",
      inputSchema: Type.Object({
        query: Type.String({ description: "Targeted memory recall query." }),
      }),
    }),
    "mcp__notion__notion-fetch": tool({
      description:
        "Retrieve a Notion page, database, or data source by URL or ID.",
      source: notionSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        id: Type.String({ description: "Notion entity URL or ID." }),
      }),
    }),
    "mcp__notion__notion-search": tool({
      description: "Search the Notion workspace and connected sources.",
      source: notionSource,
      exposure: "deferred",
      inputSchema: Type.Object({
        query: Type.String({ description: "Semantic workspace search query." }),
      }),
    }),
    systemTime: tool({
      description:
        "Return current system time. Do not use for historical or timezone-conversion requests.",
      inputSchema: Type.Object({}),
    }),
  };
}

describe("searchTools", () => {
  const testApp = useAppContext();
  let model: Awaited<ReturnType<typeof installGateway>>;

  beforeEach(async () => {
    model = await installGateway();
  });

  it("discovers deferred catalog tools from metadata and returns their schemas", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(catalog()),
      NO_COST,
    );

    expect(searchTools.description).toContain("grouped by source");
    expect(searchTools.description).toContain(
      "- memory: Long-term Junior memory storage and recall",
    );
    expect(searchTools.description).not.toContain("memory_createMemory");

    model.decide(
      toolAnswer(catalog(), null, { agentDemo_lookupCustomer: 0.9, none: 0.1 }),
    );
    const result = await searchTools.execute!(
      { query: "lookup customer", max_results: 1 },
      {},
    );

    expect(result).toMatchObject({
      query: "lookup customer",
      source: null,
      sources: [
        {
          id: "agent-demo",
          description:
            "Agent demo tools for customer health and account planning.",
        },
      ],
      total_entries: 2,
      total_matches: 1,
      returned: 1,
      results: [
        {
          tool_name: "agentDemo_lookupCustomer",
          description: "Lookup customer health for account review.",
          source: "agent-demo",
          input_schema: {
            properties: {
              customerId: {
                type: "string",
                description: "Customer identifier to inspect.",
              },
            },
          },
          call_notes: [
            "Use for renewal risk triage before drafting an account plan.",
            "Pass the customer identifier exactly as provided by the user.",
          ],
        },
      ],
    });
    expect(result).not.toHaveProperty("data");
    expect(result.results[0]).not.toHaveProperty("params");
    expect(result.results[0]).not.toHaveProperty("annotations");

    const privateTraceResult = searchTools.privateTraceResult?.(result);
    expect(privateTraceResult).toEqual({ results: result.results });
  });

  it("returns the full schema for the first result and a params summary for the rest", async () => {
    model.decide(
      toolAnswer(mixedCatalog(), null, {
        memory_searchMemories: 0.2,
        memory_createMemory: 0.7,
        none: 0.1,
      }),
    );
    const search = await createSearchToolsTool(
      testApp(),
      toolPool(mixedCatalog()),
      NO_COST,
    ).execute!({ query: "create memory" }, {});
    expect(search.results).toEqual([
      {
        id: "tool:memory_createMemory",
        execution_tool: "executeTool",
        tool_name: "memory_createMemory",
        description: "Store an explicit long-term memory.",
        source: "memory",
        input_schema: expect.objectContaining({ required: ["content"] }),
      },
      {
        id: "tool:memory_searchMemories",
        execution_tool: "executeTool",
        tool_name: "memory_searchMemories",
        description: "Search active memories visible in the current context.",
        source: "memory",
        params: "query: string",
      },
    ]);

    const source = { id: "tracker", description: "Issue tracking" };
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool({
        tracker_updateIssue: tool({
          description: "Update an issue's state, labels, or assignee.",
          source,
          exposure: "deferred",
          inputSchema: Type.Object({
            key: Type.String({ description: "Issue key." }),
            state: Type.Optional(
              Type.Union([Type.Literal("open"), Type.Literal("closed")]),
            ),
            labels: Type.Optional(
              Type.Array(
                Type.Object({
                  name: Type.String(),
                  color: Type.Optional(Type.String()),
                }),
              ),
            ),
            assignee: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          }),
        }),
        tracker_getIssue: tool({
          description: "Get an issue.",
          source,
          exposure: "deferred",
          inputSchema: Type.Object({ key: Type.String() }),
        }),
        tracker_listProjects: tool({
          description: "List projects.",
          source,
          exposure: "deferred",
          inputSchema: Type.Object({}),
        }),
        tracker_listIssues: tool({
          description: "List issues.",
          source,
          exposure: "deferred",
          inputSchema: Type.Object({
            project: Type.String(),
            limit: Type.Number({ default: 20 }),
          }),
        }),
        tracker_moveIssue: tool({
          description: "Move an issue.",
          source,
          exposure: "deferred",
          inputSchema: Type.Union([
            Type.Object({ key: Type.String(), project: Type.String() }),
            Type.Object({ key: Type.String(), board: Type.String() }),
          ]),
        }),
      }),
      NO_COST,
    );

    const listing = await searchTools.execute!({ source: "tracker" }, {});
    expect(
      listing.results.map((result) =>
        "tool_name" in result
          ? {
              tool_name: result.tool_name,
              input_schema: result.input_schema,
              params: result.params,
            }
          : result.id,
      ),
    ).toEqual([
      { tool_name: "tracker_getIssue", params: "key: string" },
      {
        tool_name: "tracker_listIssues",
        params: "project: string, limit?: number",
      },
      { tool_name: "tracker_listProjects", params: "No arguments." },
      {
        tool_name: "tracker_moveIssue",
        params:
          "{ key: string, project: string } | { key: string, board: string }",
      },
      {
        tool_name: "tracker_updateIssue",
        params:
          'key: string, state?: "open" | "closed", labels?: { name: string, color?: string }[], assignee?: string | null',
      },
    ]);
  });

  it("filters by source and omits per-tool source in filtered results", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(catalog()),
      NO_COST,
    );

    model.decide(
      toolAnswer(catalog(), "memory", { memory_createMemory: 0.9, none: 0.1 }),
      { tool: "none" },
    );
    const result = await searchTools.execute!(
      { source: "memory", query: "create a memory" },
      {},
    );

    expect(result).toMatchObject({
      source: "memory",
      sources: [
        {
          id: "memory",
          description: "Long-term Junior memory storage and recall",
        },
      ],
      total_eligible: 1,
      total_matches: 1,
      returned: 1,
      results: [
        {
          tool_name: "memory_createMemory",
          description: "Create long-term memory records for explicit requests.",
        },
      ],
    });
    expect(result.results[0]).not.toHaveProperty("source");

    const noMatchResult = await searchTools.execute!(
      { source: "memory", query: "customer" },
      {},
    );

    expect(noMatchResult).toMatchObject({
      source: "memory",
      sources: [
        {
          id: "memory",
          description: "Long-term Junior memory storage and recall",
        },
      ],
      total_eligible: 1,
      total_matches: 0,
      returned: 0,
      results: [],
    });
  });

  it("ranks production search variations by relevant catalog metadata", () => {
    const cases = [
      ["clone repository", "github_cloneRepository", "github"],
      ["repository clone", "github_cloneRepository", "github"],
      ["clone repository sandbox", "github_cloneRepository", "github"],
      [
        "clone repository inspect source code commits",
        "github_cloneRepository",
        "github",
      ],
      [
        "clone repository inspect GitHub source code pull requests commits",
        "github_cloneRepository",
        "github",
      ],
      [
        "clone repository list code contents",
        "github_cloneRepository",
        undefined,
      ],
      ["search code repository", "github_getRepository", "github"],
      ["repositories", "github_getRepository", "github"],
      ["comment on issue", "github_commentOnIssue", "github"],
      ["issue comments", "github_commentOnIssue", undefined],
      ["create issue", "github_createIssue", "github"],
      ["create issue", "mcp__linear__create_issue", "linear"],
      ["update GitHub issue", "github_updateIssue", "github"],
      ["create pull request", "github_createPullRequest", "github"],
      ["GitHub create pull request", "github_createPullRequest", "github"],
      ["update pull request", "github_updatePullRequest", "github"],
    ] as const;

    for (const [query, expectedTool, source] of cases) {
      const { matches } = searchCapabilities(
        toolPool(mixedCatalog()),
        query,
        source ?? null,
      );

      expect({ query, top: matches[0] }).toEqual({
        query,
        top: `tool:${expectedTool}`,
      });
    }
  });

  it("returns related candidates for broad production queries", () => {
    const cases = [
      [
        "pull request checks details diff comments",
        "github_getPullRequest",
        "github",
      ],
      [
        "search pull requests commits code github",
        "github_getPullRequest",
        "github",
      ],
      ["issue", "mcp__linear__get_issue", "linear"],
    ] as const;

    for (const [query, expectedTool, source] of cases) {
      const { matches } = searchCapabilities(
        toolPool(mixedCatalog()),
        query,
        source,
      );

      expect({ query, matches }).toEqual({
        query,
        matches: expect.arrayContaining([`tool:${expectedTool}`]),
      });
    }
  });

  it("puts a tool first with no model call when the query is its exact name", async () => {
    const source = {
      id: "bigquery",
      description: "Read-only SQL on the data warehouse.",
    };
    const bigqueryTool = (description: string) =>
      tool({
        description,
        source,
        exposure: "deferred",
        inputSchema: Type.Object(
          { sql: Type.String({ description: "SQL to run." }) },
          { additionalProperties: false },
        ),
      });
    const tools = {
      bigquery_query: bigqueryTool("Run a read-only SQL query."),
      bigquery_queryStatus: bigqueryTool("Get the status of a query job."),
      bigquery_listTables: bigqueryTool("List the tables you can query."),
      bigquery_getTableSchema: bigqueryTool("Get the schema of a table."),
    };

    model.decide({ tool: "none" }, { tool: "none" });
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(tools),
      NO_COST,
    );
    for (const [query, sourceId] of [
      ["bigquery_query", null],
      [" bigquery_query ", "bigquery"],
    ] as const) {
      const result = await searchTools.execute!(
        { query, source: sourceId },
        {},
      );

      expect(result.results[0]).toMatchObject({
        tool_name: "bigquery_query",
        input_schema: expect.anything(),
      });
    }
    expect(await modelCalls()).toEqual([]);
  });

  it("returns the closest tools with a note when the decision says that none fits", async () => {
    model.decide(
      toolAnswer(mixedCatalog(), "github", {
        github_updateIssue: 0.1,
        github_createIssue: 0.3,
        none: 0.6,
      }),
    );
    const result = await createSearchToolsTool(
      testApp(),
      toolPool(mixedCatalog()),
      NO_COST,
    ).execute!({ query: "create issue template", source: "github" }, {});

    expect(labels(result.results)).toEqual([
      "github_createIssue",
      "github_updateIssue",
    ]);
    expect(result.note).toContain("the closest");
  });

  it("decides from the probability of none, not from the likeliest option", async () => {
    const noteFor = async (answer: Record<string, number>) => {
      model.decide(toolAnswer(mixedCatalog(), "github", answer));
      const { results, note } = await createSearchToolsTool(
        testApp(),
        toolPool(mixedCatalog()),
        NO_COST,
      ).execute!({ query: "file a ticket", source: "github" }, {});
      expect(labels(results)).toEqual([
        "github_createIssue",
        "github_updateIssue",
      ]);
      return note;
    };

    expect(
      await noteFor({
        github_createIssue: 0.34,
        github_updateIssue: 0.3,
        none: 0.36,
      }),
    ).toBeUndefined();
    expect(
      await noteFor({
        github_createIssue: 0.5,
        github_updateIssue: 0.05,
        none: 0.45,
      }),
    ).toContain("the closest");
  });

  it("returns the picked tool and at most 2 other likely tools", async () => {
    const found = async (answer: Record<string, number>) => {
      model.decide(toolAnswer(mixedCatalog(), null, answer));
      const { results } = await createSearchToolsTool(
        testApp(),
        toolPool(mixedCatalog()),
        NO_COST,
      ).execute!({ query: "work with an issue" }, {});
      return labels(results);
    };

    expect(
      await found({
        github_updateIssue: 0.2,
        github_createIssue: 0.4,
        mcp__linear__get_issue: 0.15,
        github_commentOnIssue: 0.24,
        none: 0.01,
      }),
    ).toEqual([
      "github_createIssue",
      "github_commentOnIssue",
      "github_updateIssue",
    ]);
    expect(
      await found({
        github_createIssue: 0.8,
        github_updateIssue: 0.05,
        none: 0.15,
      }),
    ).toEqual(["github_createIssue", "github_updateIssue"]);
  });

  it("falls back to keyword search when the decision call fails", async () => {
    const search = async (query: string) =>
      labels(
        (
          await createSearchToolsTool(
            testApp(),
            toolPool(mixedCatalog()),
            NO_COST,
          ).execute!({ query, source: "github" }, {})
        ).results,
      );

    const expectKeywordSearch = async () => {
      expect((await search("create pull request"))[0]).toBe(
        "github_createPullRequest",
      );
      expect(await search("waterdog")).toEqual([]);
    };

    await setModelRules([{ match: { task: "decision" }, ...modelRejected() }]);
    await expectKeywordSearch();
    expect(await modelCalls()).toHaveLength(2);

    model.decide({ tool: null }, { tool: null });
    await expectKeywordSearch();
  });

  it("does not fall back when the caller cancels the search", async () => {
    await expect(
      createSearchToolsTool(testApp(), toolPool(mixedCatalog()), NO_COST)
        .execute!({ query: "create issue" }, { signal: AbortSignal.abort() }),
    ).rejects.toThrow("AI provider error");
  });

  it("offers the best keyword matches when the catalog has more tools than a decision can hold", async () => {
    const source = { id: "reports", description: "Reports" };
    const reportTool = (description: string) =>
      tool({
        description,
        source,
        exposure: "deferred",
        inputSchema: Type.Object({}),
      });
    const tools = {
      ...Object.fromEntries(
        Array.from({ length: 300 }, (_, index) => [
          `reports_run${index}`,
          reportTool("Run a report."),
        ]),
      ),
      reports_zebraCensus: reportTool("Run the zebra census report."),
    };
    model.decide({ tool: "tool_0" }, { tool: "tool_253" });
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(tools),
      NO_COST,
    );

    const search = async (query: string) =>
      labels((await searchTools.execute!({ query }, {})).results);

    expect(await search("zebra report")).toEqual(["reports_zebraCensus"]);
    expect(await search("zebra report")).toEqual([
      expect.stringMatching(/^reports_run\d+$/),
    ]);
    expect(await search("waterdog")).toEqual([]);
    expect(await modelCalls()).toHaveLength(2);
  });

  it("describes tools to the decision with their parameters and the values that these allow, and cuts only the longest texts to fit", () => {
    const report = (description: string) =>
      tool({
        description,
        exposure: "deferred",
        inputSchema: Type.Object({
          method: Type.Union([Type.Literal("get"), Type.Literal("get_diff")]),
          id: Type.Number(),
        }),
      });
    const { texts, trimmed } = decisionTexts(
      toolPool({
        reports_read: report("Read a report."),
        reports_long: report("long ".repeat(20_000)),
        reports_longer: report("longer ".repeat(20_000)),
      }),
    );

    expect(texts[0]).toBe(
      "reports_read: Read a report. Parameters: method (get, get_diff), id.",
    );
    expect(texts[1]).toHaveLength(texts[2]!.length);
    expect(texts.join("").length).toBeLessThanOrEqual(90_000);
    expect(trimmed).toBe(2);
  });

  it("drops weak matches that share only common words", () => {
    const { matches: names } = searchCapabilities(
      toolPool(mixedCatalog()),
      "create pull request",
      "github",
    );

    expect(names[0]).toBe("tool:github_createPullRequest");
    for (const unrelated of [
      "tool:github_cloneRepository",
      "tool:github_getRepository",
      "tool:github_updateIssue",
    ]) {
      expect(names).not.toContain(unrelated);
    }
  });

  it("does not match partial words or unrelated production queries", () => {
    for (const [query, source] of [
      ["version", null],
      ["waterdog", "memory"],
    ] as const) {
      const { matches } = searchCapabilities(
        toolPool(mixedCatalog()),
        query,
        source,
      );

      expect({ query, matches }).toEqual({ query, matches: [] });
    }
  });

  it("lists provider tools when a production search omits its query", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(mixedCatalog()),
      NO_COST,
    );

    const result = await searchTools.execute!(
      { source: "notion", max_results: 20 },
      {},
    );

    expect(result).toMatchObject({
      query: null,
      source: "notion",
      total_eligible: 2,
      total_matches: 2,
      returned: 2,
      results: [
        { tool_name: "mcp__notion__notion-fetch" },
        { tool_name: "mcp__notion__notion-search" },
      ],
    });
  });

  it("returns known sources without throwing for an unknown source", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(catalog()),
      NO_COST,
    );

    const result = await searchTools.execute!(
      { source: "missing", query: "memory" },
      {},
    );

    expect(result).toMatchObject({
      source: "missing",
      sources: [{ id: "agent-demo" }, { id: "memory" }],
      total_eligible: 0,
      total_matches: 0,
      returned: 0,
      results: [],
    });
  });

  it("bounds empty all-source search while listing known sources", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(catalog()),
      NO_COST,
    );

    const result = await searchTools.execute!(
      { query: "", max_results: 1 },
      {},
    );

    expect(result).toMatchObject({
      query: "",
      source: null,
      sources: [
        {
          id: "agent-demo",
          description:
            "Agent demo tools for customer health and account planning.",
        },
        {
          id: "memory",
          description: "Long-term Junior memory storage and recall",
        },
      ],
      total_eligible: 2,
      total_matches: 2,
      returned: 1,
    });
    expect(result.results).toHaveLength(1);
  });

  it("returns compact source ids for mixed-source results", async () => {
    const searchTools = createSearchToolsTool(
      testApp(),
      toolPool(catalog()),
      NO_COST,
    );

    const result = await searchTools.execute!(
      { query: "", max_results: 3 },
      {},
    );

    expect(result).toMatchObject({
      source: null,
      sources: [
        {
          id: "agent-demo",
          description:
            "Agent demo tools for customer health and account planning.",
        },
        {
          id: "memory",
          description: "Long-term Junior memory storage and recall",
        },
      ],
      returned: 2,
      results: [
        {
          tool_name: "agentDemo_lookupCustomer",
          source: "agent-demo",
        },
        {
          tool_name: "memory_createMemory",
          source: "memory",
        },
      ],
    });
  });

  it("summarizes model-visible descriptions", () => {
    expect(
      summarizeModelVisibleDescription(
        `  First paragraph with\nextra spacing.  \n\nSecond paragraph.`,
      ),
    ).toBe("First paragraph with extra spacing.");

    expect(summarizeModelVisibleDescription("x".repeat(220))).toHaveLength(180);
    expect(summarizeModelVisibleDescription("x".repeat(220))).toMatch(
      /\.\.\.$/,
    );
  });
});
