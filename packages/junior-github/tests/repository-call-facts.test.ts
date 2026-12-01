import { describe, expect, it } from "vitest";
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
