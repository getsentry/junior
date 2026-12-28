import { describeEval } from "vitest-evals";
import { toolSearchEvals } from "../../src/tool-search-harness";

describeEval("Tool Search", toolSearchEvals, (it) => {
  it("when no GitHub tool lists issues, it picks the issue skill", async ({
    run,
  }) => {
    await run({
      query: "list issues",
      source: "github",
      expected: "skill:github-issues",
    });
  });

  it("when no GitHub tool merges a pull request, it picks the code skill", async ({
    run,
  }) => {
    await run({
      query: "merge a pull request",
      source: "github",
      expected: "skill:github-code",
    });
  });

  it("when the query says open an issue, it picks the create tool or the issue skill", async ({
    run,
  }) => {
    await run({
      query: "open an issue",
      source: "github",
      expected: ["tool:github_createIssue", "skill:github-issues"],
    });
  });

  it("when no GitHub tool deletes a branch, it picks the code skill", async ({
    run,
  }) => {
    await run({
      query: "delete a branch",
      source: "github",
      expected: "skill:github-code",
    });
  });

  it("when the agent tool is not in the catalog, it says that none fits", async ({
    run,
  }) => {
    await run({ query: "spawn agent reviewer", source: null, expected: null });
  });

  it("when a skill, but no tool, searches code, it picks the skill", async ({
    run,
  }) => {
    await run({
      query: "search code",
      source: null,
      expected: "skill:github-code",
    });
  });

  it("when one tool has the action and another the object, it picks the skill", async ({
    run,
  }) => {
    await run({
      query: "create repository",
      source: "github",
      expected: "skill:github-code",
    });
  });

  it("when the query names the provider, it picks that provider's tool", async ({
    run,
  }) => {
    await run({
      query:
        "create an issue in the ENG project, our team tracks work in Tracker",
      source: null,
      expected: "tool:tracker_create_issue",
    });
  });

  it("when the query says closing an issue, it picks the update tool", async ({
    run,
  }) => {
    await run({
      query: "closing an issue",
      source: "github",
      expected: "tool:github_updateIssue",
    });
  });

  it("when the query closes an issue by its reference only, it picks the update tool", async ({
    run,
  }) => {
    await run({
      query: "close acme/storefront#204, it was fixed last week",
      source: null,
      expected: "tool:github_updateIssue",
    });
  });

  it("when the query asks which GitHub events can be watched, it picks the event type search", async ({
    run,
  }) => {
    await run({
      query: "GitHub events watch pull request issue release deployments",
      source: "resource-watches",
      expected: "tool:searchEventTypes",
    });
  });

  it("when the query asks for work that a skill describes, it picks the skill", async ({
    run,
  }) => {
    await run({
      query: "how to fix failing GitHub Actions checks on a branch and push",
      source: null,
      expected: "skill:github-code",
    });
  });

  it("when the query says remember something, it picks the create tool", async ({
    run,
  }) => {
    await run({
      query: "remember something",
      source: "memory",
      expected: "tool:memory_createMemory",
    });
  });

  it("when one of several actions has a tool, it picks that tool", async ({
    run,
  }) => {
    await run({
      query:
        "GitHub create issue search issues get repository search code github",
      source: "github",
      expected: "tool:github_createIssue",
    });
  });

  it("when none of several actions has a tool, it picks the skill", async ({
    run,
  }) => {
    await run({
      query:
        "GitHub read file contents at ref, search code, list commits by author",
      source: "github",
      expected: "skill:github-code",
    });
  });

  it("when only the end of a tool description names the action, it picks that tool", async ({
    run,
  }) => {
    await run({
      query: "find conversation by message/title across all conversations",
      source: "agents",
      expected: "tool:listAgents",
    });
  });

  it("when the query describes an event automation, it picks the create tool", async ({
    run,
  }) => {
    await run({
      query:
        "create event automation GitHub pull request review changes requested post response to Slack channel",
      source: "automations",
      expected: "tool:createAutomation",
    });
  });

  it("when the query asks an automation to post to a thread, it still picks the create tool", async ({
    run,
  }) => {
    await run({
      query:
        "create scheduled automation recurring interval every five minutes post to this thread check GitHub pull request status",
      source: "automations",
      expected: "tool:createAutomation",
    });
  });

  it("when the query does not say what it renames, the update tool is still first", async ({
    run,
  }) => {
    await run({
      query: "call this one Q1 billing cleanup",
      source: null,
      expected: "tool:updateThread",
    });
  });

  it("when the query asks for a reminder in a thread, it still picks the create tool", async ({
    run,
  }) => {
    await run({
      query:
        "create scheduled automation one-time reminder tomorrow 3pm reply in this thread",
      source: "automations",
      expected: "tool:createAutomation",
    });
  });

  it("when the query reopens an issue by its reference, it picks the issue tool", async ({
    run,
  }) => {
    await run({
      query: "reopen acme/api#77, it broke again",
      source: null,
      expected: "tool:github_updateIssue",
    });
  });
});
