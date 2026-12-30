import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { describe, expect, it } from "vitest";
import { gitHubGetRepositoryTool } from "../src/tools/get-repository";
import { createGitHubApiTestAdapter } from "./github-api-adapter";
function toolContext(responses: Array<{ body?: unknown; status?: number }>) {
  const adapter = createGitHubApiTestAdapter(responses);
  const ctx = {
    egress: adapter.egress,
    events: { canSubscribe: true },
  };
  return { adapter, tool: bindPluginTool(gitHubGetRepositoryTool, ctx) };
}

describe("getRepository", () => {
  it("returns repository metadata and a subscription hint", async () => {
    const { adapter, tool } = toolContext([
      {
        body: {
          default_branch: "main",
          description: "The Junior repository",
          full_name: "GetSentry/Junior",
          html_url: "https://github.com/getsentry/junior",
          private: true,
        },
      },
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior" },
        { toolCallId: "get-repository" },
      ),
    ).resolves.toMatchObject({
      default_branch: "main",
      full_name: "GetSentry/Junior",
      subscribable: {
        identifier: "getsentry/junior",
        label: "GitHub repository GetSentry/Junior",
        namespace: "github",
        suggested_events: [
          "issue.opened",
          "pull_request.opened",
          "issue.comment.created",
          "issue.closed",
          "issue.reopened",
          "pull_request.checks.failed",
          "pull_request.checks.warned",
          "pull_request.comment.created",
          "pull_request.ready_for_review",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
          "pull_request.merge_conflict",
        ],
        supported_events: [
          "deployment.created",
          "deployment.queued",
          "deployment.pending",
          "deployment.in_progress",
          "deployment.succeeded",
          "deployment.failed",
          "deployment.error",
          "issue.comment.created",
          "issue.opened",
          "issue.closed",
          "issue.reopened",
          "issue.updated",
          "pull_request.checks.completed",
          "pull_request.checks.failed",
          "pull_request.checks.passed",
          "pull_request.checks.recovered",
          "pull_request.checks.warned",
          "pull_request.comment.created",
          "pull_request.opened",
          "pull_request.reopened",
          "pull_request.ready_for_review",
          "pull_request.converted_to_draft",
          "pull_request.synchronized",
          "pull_request.review_requested",
          "pull_request.review.approved",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
          "pull_request.merge_conflict",
          "pull_request.merge_conflict.resolved",
        ],
        type: "repository",
      },
    });
    expect(adapter.requests()).toEqual([
      expect.objectContaining({
        operation: "github.repository.get",
        provider: "github",
      }),
    ]);
  });

  it("reports a missing repository as a repairable tool error", async () => {
    const { tool } = toolContext([
      { body: { message: "Not Found" }, status: 404 },
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/missing" },
        { toolCallId: "missing-repository" },
      ),
    ).rejects.toMatchObject({
      message:
        "GitHub repository lookup failed with HTTP 404. Check repo. If it is correct, the GitHub App cannot see the repository.",
      name: "PluginToolInputError",
    });
  });

  it("reports other lookup failures as system errors", async () => {
    const { tool } = toolContext([
      { body: { message: "Server Error" }, status: 503 },
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior" },
        { toolCallId: "failed-repository" },
      ),
    ).rejects.toMatchObject({
      message: "GitHub repository lookup failed with HTTP 503",
      name: "Error",
    });
  });
});
