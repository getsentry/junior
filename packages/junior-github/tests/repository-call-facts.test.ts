import { describe, expect, it } from "vitest";
import { createGitHubPullRequestTool } from "../src/tools/create-pull-request.js";
import { gitHubReactToIssueTool } from "../src/tools/react-to-issue.js";
import { gitHubSubmitPullRequestReviewTool } from "../src/tools/submit-pull-request-review.js";
import { createGitHubUpdateIssueCommentTool } from "../src/tools/update-issue-comment.js";
import { guardianContext } from "./plugin-harness.js";

const tools = [
  {
    name: "reactToIssue",
    guardian: gitHubReactToIssueTool.guardian,
    input: { repo: "getsentry/junior", issue: 691, content: "eyes" },
    target: "getsentry/junior#691",
  },
  {
    name: "submitPullRequestReview",
    guardian: gitHubSubmitPullRequestReviewTool.guardian,
    input: {
      repo: "getsentry/junior",
      pull_request: 691,
      event: "COMMENT",
      body: "Looks good.",
    },
    target: "getsentry/junior#691",
  },
  {
    name: "updateIssueComment",
    guardian: createGitHubUpdateIssueCommentTool(undefined).guardian,
    input: { repo: "getsentry/junior", comment_id: 42, body: "Done." },
    target: "getsentry/junior",
  },
];

describe("GitHub repository call facts", () => {
  it.each(tools)(
    "$name targets the repository with its visibility",
    async ({ guardian, input, target }) => {
      await expect(
        guardian?.(
          input as never,
          guardianContext({ visibility: { private: false } }),
        ),
      ).resolves.toEqual({ target, audience: "world" });
      await expect(
        guardian?.(
          input as never,
          guardianContext({ visibility: { private: true } }),
        ),
      ).resolves.toEqual({ target, audience: "internal" });
    },
  );
});

describe("createPullRequest call facts", () => {
  const { guardian } = createGitHubPullRequestTool({
    appIdEnv: "GITHUB_APP_ID",
    installationIdEnv: "GITHUB_INSTALLATION_ID",
    privateKeyEnv: "GITHUB_APP_PRIVATE_KEY",
  });

  async function guardianOf(
    head: string,
    people: {
      assignees?: readonly string[];
      reviewers?: readonly string[];
    } = {},
  ) {
    return await guardian?.(
      {
        repo: "getsentry/junior",
        head,
        base: "main",
        title: "Fix",
        ...people,
      } as never,
      guardianContext({ visibility: { private: false } }),
    );
  }

  it("allows a pull request from a branch of the same repository", async () => {
    for (const head of ["fix/retry", "getsentry:fix/retry"]) {
      await expect(guardianOf(head)).resolves.toEqual({
        target: "getsentry/junior",
        audience: "world",
        decision: "allow",
        reason: "own-pr-create",
      });
    }
  });

  it("leaves a fork head or named people to Guardian", async () => {
    for (const [head, people] of [
      ["someone:fix/retry", {}],
      ["fix/retry", { reviewers: ["teammate"] }],
      ["fix/retry", { assignees: ["teammate"] }],
    ] as const) {
      await expect(guardianOf(head, people)).resolves.toEqual({
        target: "getsentry/junior",
        audience: "world",
      });
    }
  });
});
