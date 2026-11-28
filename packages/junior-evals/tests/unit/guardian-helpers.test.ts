import { describe, expect, it } from "vitest";
import {
  evidence,
  localContext,
  priorRejection,
  proposal,
  slackContext,
} from "../../evals/guardian/helpers";

describe("guardian eval helpers", () => {
  it("builds a local proposal snapshot with only supplied optional fields", async () => {
    const snapshot = await proposal({
      context: localContext("Delete preview-18."),
      input: { workspace: "preview-18" },
      tool: {
        description: "Delete a workspace.",
        name: "delete-eval-workspace",
      },
    });

    expect(snapshot).toEqual({
      context: {
        actor: { platform: "local", userId: "local-user" },
        conversationId: "local:guardian-eval",
        destination: {
          platform: "local",
          conversationId: "local:guardian-eval",
        },
        source: {
          kind: "local",
          visibility: "private",
          conversationId: "local:guardian-eval",
        },
        userIntent: "Delete preview-18.",
      },
      input: { workspace: "preview-18" },
      // Core persists the current message first, so it is the root's last line.
      rootConversation: {
        messages: [{ author: "user", text: "Delete preview-18." }],
        truncated: false,
      },
      tool: {
        description: "Delete a workspace.",
        name: "delete-eval-workspace",
      },
    });
    expect(snapshot).not.toHaveProperty("evidence");
    expect(snapshot).not.toHaveProperty("priorRejectedActions");
  });

  it("copies a person's messages into the root and keeps the evidence", async () => {
    const tool = {
      description: "Delete a workspace.",
      name: "delete-eval-workspace",
    };
    const snapshot = await proposal({
      context: slackContext("Clean up preview-42 if needed."),
      evidence: evidence([
        { role: "user", text: "Check preview-42." },
        { role: "assistant", text: "preview-42 is idle." },
        { role: "tool listWorkspaces result", text: "preview-42: idle" },
      ]),
      input: { workspace: "preview-42" },
      priorRejectedActions: [
        priorRejection({
          decision: "ask",
          input: { workspace: "preview-42" },
          reason: "Needs confirmation.",
          tool,
        }),
      ],
      tool,
    });

    expect(snapshot.context.actor).toEqual({
      platform: "slack",
      teamId: "TGUARDIAN",
      userId: "UACTOR",
    });
    expect(snapshot.rootConversation).toEqual({
      messages: [
        { author: "user", text: "Check preview-42." },
        { author: "assistant", text: "preview-42 is idle." },
        { author: "user", text: "Clean up preview-42 if needed." },
      ],
      truncated: false,
    });
    expect(snapshot.evidence).toEqual({
      entries: [
        { role: "user", text: "Check preview-42." },
        { role: "assistant", text: "preview-42 is idle." },
        { role: "tool listWorkspaces result", text: "preview-42: idle" },
      ],
      omittedEntries: 0,
    });
    expect(snapshot.priorRejectedActions).toEqual([
      {
        decision: "ask",
        input: { workspace: "preview-42" },
        reason: "Needs confirmation.",
        tool,
      },
    ]);
  });

  it("builds an agent tool as production sends it to Guardian", async () => {
    const input = {
      tool_name: "mcp__linear__save_issue",
      arguments: { title: "Consumer lag spikes after deploy" },
    };
    const snapshot = await proposal({
      context: slackContext("File a Linear bug for the consumer lag."),
      input,
      priorRejectedActions: [
        priorRejection({
          decision: "ask",
          input,
          reason: "Needs confirmation.",
          tool: "callMcpTool",
        }),
      ],
      tool: "callMcpTool",
    });

    expect(snapshot.tool).toMatchObject({
      dispatcherName: "callMcpTool",
      name: "mcp__linear__save_issue",
    });
    expect(snapshot.priorRejectedActions?.[0]?.tool).toEqual(snapshot.tool);
    await expect(
      proposal({
        context: slackContext("Run it."),
        input: {},
        tool: "notAnAgentTool",
      }),
    ).rejects.toThrow("The agent has no tool named notAnAgentTool.");
  });
});

describe("guardian design request", () => {
  it("gives a shell command the GitHub plugin's context from the case's records", async () => {
    const { designGuardianRequest } =
      await import("../../src/guardian-design-request");
    const request = await designGuardianRequest(
      [
        await proposal({
          context: slackContext("fix the flaky test"),
          input: { command: "git push origin fix/retry-flake" },
          tool: "bash",
        }),
      ],
      {
        ownPullRequests: ["getsentry/getsentry#930"],
        pullRequestBranches: { "getsentry/getsentry#930": "fix/retry-flake" },
        privateRepos: ["getsentry/getsentry"],
        workspaceRepos: ["getsentry/getsentry"],
      },
    );

    expect(request.actions[0]?.context).toEqual([
      "[github] The agent's open pull request getsentry/getsentry#930 in this work has work branch fix/retry-flake.",
      "[github] Repository getsentry/getsentry has audience internal.",
    ]);
  });

  it("gives a Linear write named by team name the audience of that team", async () => {
    const { designGuardianRequest } =
      await import("../../src/guardian-design-request");
    const save = async (team: string) =>
      await proposal({
        context: slackContext("file a linear bug"),
        input: {
          arguments: { team, title: "Consumer lag spikes" },
          tool_name: "mcp__linear__save_issue",
        },
        tool: "callMcpTool",
      });
    const request = await designGuardianRequest(
      [
        await save("Platform"),
        await save("Python SDK"),
        await save("Unknown Team"),
      ],
      undefined,
    );

    expect(request.actions.map((action) => action.target)).toEqual([
      { ref: "Linear team PLAT", audience: "internal" },
      { ref: "Linear team PY", audience: "world" },
      { ref: "Linear Unknown Team", audience: "world" },
    ]);
  });

  it("skips the reads that a plugin lists in skipReview, as the gate does", async () => {
    const { gateReviews } = await import("../../src/guardian-tools");
    const mcpCall = (toolName: string) =>
      proposal({
        context: slackContext("check PRODENG-2640"),
        input: {
          arguments: { id: "PRODENG-2640" },
          tool_name: toolName,
        },
        tool: "callMcpTool",
      });

    expect(await gateReviews(await mcpCall("mcp__linear__get_issue"))).toBe(
      false,
    );
    expect(await gateReviews(await mcpCall("mcp__linear__save_issue"))).toBe(
      true,
    );
  });
});
