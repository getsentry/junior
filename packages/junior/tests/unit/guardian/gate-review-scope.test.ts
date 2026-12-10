import { describe, expect, it, vi } from "vitest";
import { useAppContext } from "../../fixtures/app-context";
import {
  definition,
  reviewContext,
  reviewToolAction,
  type ProposalReviewer,
} from "../../fixtures/guardian-gate";

describe("which tool actions Guardian reviews", () => {
  const testApp = useAppContext();

  it("preserves execution behavior for unclassified core tools", async () => {
    const reviewer = { review: vi.fn() };
    const resolveApprovalMetadata = vi.fn();

    await reviewToolAction(
      "tool-call",
      "generateReport",
      definition({ resolveApprovalMetadata }),
      { reportId: "weekly" },
      reviewContext(testApp(), reviewer),
    );

    expect(reviewer.review).not.toHaveBeenCalled();
    expect(resolveApprovalMetadata).not.toHaveBeenCalled();
  });

  it("reviews auto plugin actions with exact input and safe context", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Matches the scheduled request.",
    }));
    const tool = definition({
      approvalMode: "auto",
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      describeProposal: ({ reportId }) => `Generate report ${reportId}.`,
      identity: {
        id: "scheduler.generateReport",
        name: "generateReport",
        plugin: "scheduler",
      },
      source: {
        id: "scheduler",
        description: "Scheduled work",
      },
    });

    await reviewToolAction(
      "tool-call",
      "scheduler_generateReport",
      tool,
      { reportId: "weekly" },
      reviewContext(testApp(), { review }),
    );

    const proposal = review.mock.calls[0]![0];
    expect(proposal).toMatchObject({
      context: {
        actor: { platform: "system", name: "scheduler" },
        conversationId: "local:approval-test",
        userIntent: "Run my scheduled report.",
      },
      evidence: {
        entries: [
          { role: "user", text: "Run the report I described yesterday." },
        ],
        omittedEntries: 2,
      },
      input: { reportId: "weekly" },
      tool: {
        name: "scheduler_generateReport",
        proposalDescription: "Generate report weekly.",
      },
    });
    expect(JSON.stringify(proposal)).not.toContain("must-not-reach-guardian");
  });

  it("reviews auto actions when tool annotations are missing", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Unknown risk needs review.",
    }));

    await reviewToolAction(
      "tool-call",
      "callMcpTool",
      definition({
        approvalMode: "auto",
        // Without `readOnlyHint: true`, partial annotations are unknown risk.
        annotations: {
          destructiveHint: false,
          openWorldHint: false,
        },
        resolveApprovalMetadata: async () => ({
          serverHints: {
            destructiveHint: false,
            openWorldHint: false,
          },
          description: "Call a remote MCP tool.",
          name: "mcp__demo__search",
        }),
      }),
      { tool_name: "mcp__demo__search" },
      reviewContext(testApp(), { review }),
    );

    expect(review).toHaveBeenCalledTimes(1);
  });

  it("reviews auto actions when annotations are absent", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Unknown risk needs review.",
    }));

    await reviewToolAction(
      "tool-call",
      "callMcpTool",
      definition({
        approvalMode: "auto",
        resolveApprovalMetadata: async () => ({
          description: "Call a remote MCP tool with no annotations.",
          name: "mcp__demo__search",
        }),
      }),
      { tool_name: "mcp__demo__search" },
      reviewContext(testApp(), { review }),
    );

    expect(review).toHaveBeenCalledTimes(1);
  });

  it("skips review of a read-only plugin action", async () => {
    const review = vi.fn<ProposalReviewer["review"]>();
    const pluginTool = definition({
      approvalMode: "auto",
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      identity: {
        id: "github.getIssue",
        name: "getIssue",
        plugin: "github",
      },
      source: { id: "github", description: "GitHub" },
    });

    await reviewToolAction(
      "plugin-call",
      "github_getIssue",
      pluginTool,
      { issue: 1, repo: "getsentry/junior" },
      reviewContext(testApp(), { review }),
    );

    expect(review).not.toHaveBeenCalled();
  });

  it("skips review of a read-only shell command and reviews any other", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Builds in the Sandbox.",
    }));
    const context = reviewContext(testApp(), { review });

    await reviewToolAction(
      "read-call",
      "bash",
      definition(),
      { command: "rg -n mayReviewCall src | head" },
      context,
    );
    await reviewToolAction(
      "build-call",
      "bash",
      definition(),
      { command: "pnpm build" },
      context,
    );

    expect(review).toHaveBeenCalledTimes(1);
  });

  it("reviews a remote MCP tool that its server marks read-only", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "The server's marks are only hints.",
    }));
    const mcpTool = definition({
      approvalMode: "auto",
      annotations: {
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      resolveApprovalMetadata: async () => ({
        serverHints: { destructiveHint: false, readOnlyHint: true },
        description: "Search Linear issues.",
        name: "mcp__linear__search_issues",
        source: { id: "linear", description: "MCP provider linear" },
      }),
    });

    await reviewToolAction(
      "mcp-call",
      "callMcpTool",
      mcpTool,
      { tool_name: "mcp__linear__search_issues" },
      reviewContext(testApp(), { review }),
    );

    expect(review).toHaveBeenCalledTimes(1);
    // The proposal keeps the server's marks as `annotations`.
    expect(review.mock.calls[0]![0].tool).toMatchObject({
      annotations: { destructiveHint: false, readOnlyHint: true },
      name: "mcp__linear__search_issues",
    });
  });

  it("skips review of MCP actions that the plugin lists", async () => {
    const review = vi.fn<ProposalReviewer["review"]>();

    await reviewToolAction(
      "mcp-call",
      "callMcpTool",
      definition({
        approvalMode: "auto",
        annotations: {
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        resolveApprovalMetadata: async () => ({
          description: "Search Linear issues.",
          name: "mcp__linear__list_issues",
          skipReview: true,
          source: { id: "linear", description: "MCP provider linear" },
        }),
      }),
      { tool_name: "mcp__linear__list_issues" },
      reviewContext(testApp(), { review }),
    );

    expect(review).not.toHaveBeenCalled();
  });

  it("reviews read-only actions that are also marked destructive", async () => {
    const review = vi.fn<ProposalReviewer["review"]>(async () => ({
      decision: "allow",
      reason: "Conflicting annotations need review.",
    }));

    await reviewToolAction(
      "tool-call",
      "callMcpTool",
      definition({
        approvalMode: "auto",
        resolveApprovalMetadata: async () => ({
          serverHints: { destructiveHint: true, readOnlyHint: true },
          description: "Purge the demo cache.",
          name: "mcp__demo__purge",
          source: { id: "demo", description: "MCP provider demo" },
        }),
      }),
      { tool_name: "mcp__demo__purge" },
      reviewContext(testApp(), { review }),
    );

    expect(review).toHaveBeenCalledTimes(1);
  });
});
