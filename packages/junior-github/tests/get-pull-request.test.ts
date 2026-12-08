import type { PluginConversationMatch } from "@sentry/junior-plugin-api";
import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { describe, expect, it } from "vitest";
import { draftNextStep } from "../src/draft-readiness";
import { gitHubGetPullRequestTool } from "../src/tools/get-pull-request";
import { createGitHubApiTestAdapter } from "./github-api-adapter";
const HEAD_SHA = "c610b5d6a88c9da5d65627a1cdb3829b05c14f75";

/** A GraphQL checks response for the head commit. */
function checksResponse(
  rollup: { contexts: unknown[]; hasNextPage?: boolean } | null,
  pullRequest: Record<string, unknown> = {},
) {
  return {
    body: {
      data: {
        repository: {
          pullRequest: {
            autoMergeRequest: null,
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: rollup && {
                      contexts: {
                        nodes: rollup.contexts,
                        pageInfo: { hasNextPage: rollup.hasNextPage ?? false },
                      },
                    },
                  },
                },
              ],
            },
            mergeStateStatus: "CLEAN",
            reviewDecision: null,
            ...pullRequest,
          },
        },
      },
    },
  };
}

function checkRun(
  name: string,
  status: string,
  conclusion: string | null,
  isRequired = true,
) {
  return { __typename: "CheckRun", conclusion, isRequired, name, status };
}

/** The REST response for pull request #691. */
function pullRequestResponse() {
  return {
    body: {
      base: { ref: "main" },
      draft: false,
      head: { ref: "feat/events", sha: HEAD_SHA },
      html_url: "https://github.com/getsentry/junior/pull/691",
      id: 2900691,
      merged: false,
      number: 691,
      state: "open",
      title: "Add events",
      body: `Add **events**.<!-- Internal template note --><<!-- nested -->!-- hidden -->

<!-- junior-request-attribution:start -->
via **Alex**.
<!-- junior-request-attribution:end -->

<!-- junior-session-footer:start -->
[View Session](https://example.com/session)
<!-- junior-session-footer:end -->
<!-- unfinished comment`,
      user: { login: "alex" },
      requested_reviewers: [{ login: "sam" }],
      mergeable: null,
      changed_files: 8,
      additions: 120,
      deletions: 30,
      updated_at: "2026-09-25T13:00:00Z",
    },
  };
}

function toolContext(
  canSubscribe = true,
  responses: Array<{ body?: unknown; status?: number }> = [
    pullRequestResponse(),
    checksResponse({ contexts: [checkRun("test", "COMPLETED", "SUCCESS")] }),
  ],
) {
  const adapter = createGitHubApiTestAdapter(responses);
  const ctx = {
    egress: adapter.egress,
    events: { canSubscribe },
  };
  return { adapter, tool: bindPluginTool(gitHubGetPullRequestTool, ctx) };
}

describe("getPullRequest", () => {
  it("returns a subscribable hint for an existing pull request", async () => {
    const { adapter, tool } = toolContext();

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", pull_request: 691 },
        { toolCallId: "get-pr" },
      ),
    ).resolves.toMatchObject({
      head_sha: HEAD_SHA,
      number: 691,
      subscribable: {
        label: "GitHub PR getsentry/junior#691",
        identifier: "getsentry/junior#691",
        match: { repo: "getsentry/junior", pull_request: 691 },
        type: "pull_request",
      },
    });
    expect(adapter.requests()).toEqual([
      expect.objectContaining({
        operation: "github.pull.get",
        provider: "github",
      }),
      expect.objectContaining({
        operation: "github.pull.checks.get",
        provider: "github",
      }),
    ]);
  });

  it("lists other conversations on the pull request", async () => {
    const searches: unknown[] = [];
    let matches: PluginConversationMatch[] = [
      {
        conversationId: "agent:child",
        rootConversationId: "slack:C1:1700000000.100000",
        status: "working",
        summary: "x".repeat(400),
        title: "Fix the flaky test",
        updatedAt: "2026-09-01T12:00:00.000Z",
      },
      {
        conversationId: "slack:C2:1700000000.100000",
        status: "idle",
        updatedAt: "2026-09-25T12:00:00.000Z",
      },
    ];
    const adapter = createGitHubApiTestAdapter([
      pullRequestResponse(),
      checksResponse({ contexts: [] }),
      pullRequestResponse(),
      checksResponse({ contexts: [] }),
    ]);
    const tool = bindPluginTool(gitHubGetPullRequestTool, {
      conversations: {
        async search(input) {
          searches.push(input);
          return matches;
        },
      },
      egress: adapter.egress,
      events: { canSubscribe: false },
    });
    const execute = async () =>
      (await tool.execute?.(
        { repo: "GetSentry/Junior", pull_request: 691 },
        { toolCallId: "get-pr" },
      )) as { related_conversations?: unknown[] };

    const result = await execute();

    // GitHub's id of the pull request, so a renamed repository still finds
    // the conversations that named it by its old name.
    expect(searches).toEqual([
      {
        limit: 10,
        subject: { id: "2900691", kind: "pull_request" },
        url: "https://github.com/getsentry/junior/pull/691",
      },
    ]);
    expect(result.related_conversations).toEqual([
      {
        conversation_id: "agent:child",
        root_conversation_id: "slack:C1:1700000000.100000",
        status: "working",
        summary: `${"x".repeat(300)}…`,
        title: "Fix the flaky test",
        updated_at: "2026-09-01T12:00:00.000Z",
      },
      {
        conversation_id: "slack:C2:1700000000.100000",
        status: "idle",
        updated_at: "2026-09-25T12:00:00.000Z",
      },
    ]);

    matches = [];
    expect(await execute()).not.toHaveProperty("related_conversations");
  });

  it("returns the required checks and the merge state", async () => {
    const { adapter, tool } = toolContext(true, [
      pullRequestResponse(),
      checksResponse(
        {
          contexts: [
            checkRun("test", "COMPLETED", "SUCCESS"),
            checkRun("lint", "IN_PROGRESS", null),
            checkRun("coverage", "COMPLETED", "FAILURE", false),
            {
              __typename: "StatusContext",
              context: "deploy/preview",
              isRequired: true,
              state: "FAILURE",
            },
          ],
          hasNextPage: true,
        },
        {
          autoMergeRequest: { enabledAt: "2026-09-25T13:00:00Z" },
          mergeStateStatus: "BLOCKED",
          reviewDecision: "APPROVED",
        },
      ),
    ]);

    const result = await tool.execute?.(
      { repo: "getsentry/junior", pull_request: 691 },
      { toolCallId: "get-pr-checks" },
    );

    expect(result).toMatchObject({
      checks: {
        auto_merge: true,
        failing: ["deploy/preview"],
        incomplete: true,
        merge_state: "BLOCKED",
        passing: ["test"],
        pending: ["lint"],
        required: "failing",
        review_decision: "APPROVED",
      },
    });
    expect(await adapter.requests()[1].request.clone().json()).toMatchObject({
      operationName: "PullRequestChecks",
      variables: { name: "junior", number: 691, owner: "getsentry" },
    });
  });

  it("returns the code owners that marking a draft ready asks", async () => {
    const draft = pullRequestResponse();
    const codeOwners = (
      files: string[],
      hasNextPage: boolean,
      root: string | null = null,
    ) => ({
      body: {
        data: {
          repository: {
            github: null,
            root: root === null ? null : { text: root },
            docs: null,
            agents:
              root === null ? null : { text: "Always open PRs as draft." },
            pullRequest: {
              files: {
                nodes: files.map((path) => ({ path })),
                pageInfo: {
                  endCursor: hasNextPage ? "page-2" : null,
                  hasNextPage,
                },
              },
            },
          },
        },
      },
    });
    const { adapter, tool } = toolContext(true, [
      { body: { ...draft.body, draft: true } },
      checksResponse({ contexts: [] }),
      codeOwners(
        ["docs/guide.txt", "docs/generated/api.txt"],
        true,
        [
          "# Everything else",
          "*  @getsentry/owners",
          "/docs/ @getsentry/docs",
          "/docs/generated/",
          "*.md @alice # changelog owner",
        ].join("\n"),
      ),
      codeOwners(["CHANGELOG.md"], false),
    ]);

    const result = await tool.execute?.(
      { repo: "getsentry/junior", pull_request: 691 },
      { toolCallId: "get-draft-code-owners" },
    );

    // The last matching rule wins, and a rule with no owners clears them.
    expect(result).toMatchObject({
      agents_md: "Always open PRs as draft.",
      code_owners: ["@alice", "@getsentry/docs"],
      draft: true,
      // No required check has reported yet.
      draft_next_step: "wait",
    });
    const pages = await Promise.all(
      adapter
        .requests()
        .slice(2)
        .map((request) => request.request.clone().json()),
    );
    expect(pages).toMatchObject([
      {
        operationName: "PullRequestDraftReadiness",
        variables: {
          after: null,
          agentsExpression: "main:AGENTS.md",
          githubExpression: "main:.github/CODEOWNERS",
          number: 691,
        },
      },
      { variables: { after: "page-2" } },
    ]);
  });

  it.each([
    ["failing", false, null, ["@alice"], "fix_checks"],
    ["pending", false, null, [], "wait"],
    ["not_reported", false, null, [], "wait"],
    ["passing", true, null, [], "wait"],
    ["passing", false, "CHANGES_REQUESTED", [], "wait"],
    ["passing", false, null, ["@alice"], "request_review"],
    ["passing", false, "APPROVED", [], "mark_ready"],
    ["passing", false, null, [], "mark_ready"],
  ] as const)(
    "picks the next step of a draft with %s checks, incomplete %s, review %s, and owners %j",
    (required, incomplete, reviewDecision, codeOwners, step) => {
      expect(
        draftNextStep({ codeOwners, incomplete, required, reviewDecision }),
      ).toBe(step);
    },
  );

  it("fails when GitHub does not list the changed files of a draft with code owners", async () => {
    const draft = pullRequestResponse();
    const { tool } = toolContext(true, [
      { body: { ...draft.body, draft: true } },
      checksResponse({ contexts: [] }),
      {
        body: {
          data: {
            repository: {
              github: { text: "* @getsentry/owners" },
              root: null,
              docs: null,
              agents: null,
              pullRequest: { files: null },
            },
          },
        },
      },
    ]);

    // No files must not read as no code owners, or the draft would be
    // marked ready and ask them.
    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", pull_request: 691 },
        { toolCallId: "get-draft-without-files" },
      ),
    ).rejects.toThrow(
      "GitHub did not list the changed files of the pull request",
    );
  });

  it.each([
    { name: "no checks", rollup: null },
    {
      name: "only checks that are not required",
      rollup: {
        contexts: [checkRun("coverage", "COMPLETED", "SUCCESS", false)],
      },
    },
  ])(
    "reports that no required check reported when the head has $name",
    async ({ rollup }) => {
      const { tool } = toolContext(true, [
        pullRequestResponse(),
        checksResponse(rollup, { mergeStateStatus: "BLOCKED" }),
      ]);

      const result = await tool.execute?.(
        { repo: "getsentry/junior", pull_request: 691 },
        { toolCallId: "get-pr-no-required-checks" },
      );

      expect(result).toMatchObject({
        checks: {
          auto_merge: false,
          failing: [],
          merge_state: "BLOCKED",
          passing: [],
          pending: [],
          required: "not_reported",
        },
      });
      expect(result).not.toHaveProperty("checks.incomplete");
    },
  );

  it("omits the hint when the host cannot create subscriptions", async () => {
    const { tool } = toolContext(false);

    const result = await tool.execute?.(
      { repo: "getsentry/junior", pull_request: 691 },
      { toolCallId: "get-pr-without-subscriptions" },
    );

    expect(result).not.toHaveProperty("subscribable");
    expect(result).not.toHaveProperty("data.subscribable");
  });

  it("reports a missing pull request as a repairable tool error", async () => {
    const { tool } = toolContext(true, [
      { body: { message: "Not Found" }, status: 404 },
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", pull_request: 999999 },
        { toolCallId: "missing-pr" },
      ),
    ).rejects.toMatchObject({
      message:
        "GitHub pull request lookup failed with HTTP 404. Check repo and pull_request. If they are correct, the GitHub App cannot see the repository.",
      name: "PluginToolInputError",
    });
  });

  it("reports non-404 pull request lookup failures as runtime errors", async () => {
    const { tool } = toolContext(true, [
      { body: { message: "Internal Server Error" }, status: 500 },
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", pull_request: 691 },
        { toolCallId: "pr-lookup-500" },
      ),
    ).rejects.toMatchObject({
      message: "GitHub pull request lookup failed with HTTP 500",
      name: "Error",
    });
  });
});
