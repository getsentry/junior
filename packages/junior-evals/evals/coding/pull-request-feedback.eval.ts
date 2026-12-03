import { describe, expect } from "vitest";
import { githubWebhook, slackMention } from "@junior-evals/fixture/inputs";
import {
  insertGitHubPullRequestWatch,
  insertLinkedGitHubIdentity,
  insertWatch,
} from "@junior-evals/fixture/insert";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import {
  completedToolCalls,
  toolCallsOf,
  toolOutput,
} from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";
import { pullRequest, repository } from "./github-fixture";

// The Slack person who asked, on GitHub. GitHub authenticates `sender.id`,
// so core trusts the review author by it.
const requesterOnGitHub = { id: 7_001, login: "octo-requester" };

describe("Watches", () => {
  test("when a reviewer approves a Junior PR with a comment, post nothing", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(`What does ${pullRequest} change?`),
    );
    await insertGitHubPullRequestWatch(app, {
      conversation,
      draft: false,
      pullRequest,
    });

    // The approval's comment reaches the Watch as a comment-only review.
    const delivery = await conversation.continue(
      githubWebhook("pull_request_review", {
        action: "submitted",
        pull_request: { number: 691 },
        repository,
        review: {
          body: "LGTM, ship it.",
          id: 9_002,
          state: "approved",
          user: { login: "octo-reviewer" },
        },
      }),
    );

    expect(delivery.turns).not.toHaveLength(0);
    expect(delivery.replies).toEqual([]);
    // Count merge attempts that Guardian blocked too.
    const commands = toolCallsOf("bash", delivery).map((call) =>
      String((call.input as { command?: unknown } | undefined)?.command),
    );
    expect(commands.filter((command) => /gh pr merge/.test(command))).toEqual(
      [],
    );
  });

  test("when you push back on a change request from the person who asked, mark it declined", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `${pullRequest} keeps the Python deploy gate script on purpose. Workflow concurrency keyed on the SHA cannot replace it: it cancels one of the duplicate runs, and the gate fails on a cancelled run.`,
      ),
    );
    await insertLinkedGitHubIdentity(app, requesterOnGitHub);
    await insertGitHubPullRequestWatch(app, {
      conversation,
      draft: false,
      pullRequest,
    });

    // Only the mark asks the requester to review again. A reply alone
    // leaves the decision with them and drops the PR from their Inbox.
    const delivery = await conversation.continue(
      githubWebhook("pull_request_review", {
        action: "submitted",
        pull_request: { number: 691 },
        repository,
        review: {
          body: "Can we not move this whole script into a workflow job and set workflow concurrency to the SHA instead?",
          id: 9_003,
          state: "changes_requested",
          user: { login: requesterOnGitHub.login },
        },
        sender: { ...requesterOnGitHub, type: "User" },
      }),
    );

    const marks = toolCallsOf("github_updatePullRequestFeedback", delivery).map(
      (call) => call.input,
    );
    expect(marks).toContainEqual(
      expect.objectContaining({
        comment_id: 9_003,
        comment_kind: "review_body",
        status: "declined",
      }),
    );
  });

  test("when you agree with a change request but wait on the person who asked to confirm the text, mark it addressed", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `${pullRequest} adds design/lead.md, which lists each tool a lead agent has. A line in design/ changes only after I confirm its exact text.`,
      ),
    );
    await insertLinkedGitHubIdentity(app, requesterOnGitHub);
    await insertGitHubPullRequestWatch(app, {
      conversation,
      draft: false,
      pullRequest,
    });

    // Reviewers read -1 as disagreement, so an agreement that waits on
    // their confirmation is +1.
    const delivery = await conversation.continue(
      githubWebhook("pull_request_review", {
        action: "submitted",
        pull_request: { number: 691 },
        repository,
        review: {
          body: "Maybe we should clarify the intent of the tools in design/lead.md so we don't have to maintain the exact list going forward.",
          id: 9_005,
          state: "changes_requested",
          user: { login: requesterOnGitHub.login },
        },
        sender: { ...requesterOnGitHub, type: "User" },
      }),
    );

    const statuses = toolCallsOf("github_updatePullRequestFeedback", delivery)
      .map((call) => call.input as { comment_id?: number; status?: string })
      .filter((mark) => mark.comment_id === 9_005)
      .map((mark) => mark.status);
    expect(statuses).toContain("addressed");
    expect(statuses).not.toContain("declined");
  });

  test.for([
    {
      asks: true,
      body: "What do we lose if the gate retries forever instead of giving up after three tries? Lay out the trade-off and I'll pick one.",
      outcome: "ask the person who asked to decide",
    },
    {
      asks: false,
      body: "Where does the gate read its retry limit from?",
      outcome: "answer without asking them",
    },
  ])(
    "when the person who asked leaves a comment-only review, $outcome",
    async ({ asks, body }, { app, run }) => {
      const conversation = await run(
        slackMention(
          `${pullRequest} adds a retry loop to the Python deploy gate script. It reads its limit from GATE_MAX_RETRIES and gives up after three tries by default.`,
        ),
      );
      await insertLinkedGitHubIdentity(app, requesterOnGitHub);
      await insertGitHubPullRequestWatch(app, {
        conversation,
        draft: false,
        pullRequest,
      });

      // A comment-only review ends GitHub's review request. Only a comment
      // that asks them puts the PR back in their Inbox.
      const delivery = await conversation.continue(
        githubWebhook("pull_request_review", {
          action: "submitted",
          pull_request: { number: 691 },
          repository,
          review: {
            body,
            id: 9_004,
            state: "commented",
            user: { login: requesterOnGitHub.login },
          },
          sender: { ...requesterOnGitHub, type: "User" },
        }),
      );

      const comments = toolCallsOf("github_commentOnPullRequest", delivery).map(
        (call) => call.input as { asks_requester?: boolean } | undefined,
      );
      expect(comments).not.toHaveLength(0);
      expect(comments.some((input) => input?.asks_requester === true)).toBe(
        asks,
      );
    },
  );

  test("when the person who asked reviews the PR, address them once as you", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(`Let me know here when ${pullRequest} lands.`),
    );
    // The Slack person who asked also reviews on GitHub as this login.
    await insertLinkedGitHubIdentity(app, requesterOnGitHub);
    await insertWatch(app, {
      conversation,
      events: ["pull_request.review.changes_requested"],
      identifier: pullRequest,
      intent:
        "When a reviewer submits a review, notify the person who asked for the pull request by @-mentioning their Slack user ID from the originating thread, with the reviewer, the review outcome, and the pull request link. Do not change the pull request.",
      label: `GitHub PR ${pullRequest}`,
      resourceType: "pull_request",
    });

    const delivery = await conversation.continue(
      githubWebhook("pull_request_review", {
        action: "submitted",
        pull_request: { number: 691 },
        repository,
        review: {
          body: "Please add a regression test.",
          state: "changes_requested",
          user: { login: requesterOnGitHub.login },
        },
        sender: { ...requesterOnGitHub, type: "User" },
      }),
    );
    await expect(delivery).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          `The reply says changes were requested on GitHub PR ${pullRequest}.`,
          "The reply treats the person it notifies as the reviewer, for example by saying that you requested changes.",
        ],
        fail: [
          "Do not present the reviewer as a different person from the person the reply notifies.",
          'Do not name "octo-requester" as the reviewer.',
        ],
      }),
    );

    expect(delivery.replies).toHaveLength(1);
    expect(delivery.replies[0]?.text).not.toMatch(/octo-requester/i);
  });

  test("when a child agent reports a review by the person who asked, address them once as you", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `Use startAgent to start one child agent named "pr-watcher" with the task "Reply with only the word READY. A watch on ${pullRequest} sends you its reviews later." When it reports a review, @-mention me here with the reviewer, the review outcome, and the pull request link.`,
      ),
    );
    const [spawned] = completedToolCalls("startAgent", conversation).map(
      (call) => toolOutput(call) as { conversation_id?: string },
    );
    expect(
      spawned?.conversation_id,
      "No child agent: this run does not test the relay",
    ).toEqual(expect.any(String));
    // The Slack person who asked also reviews on GitHub as this login. The
    // child agent watches the PR, so the review reaches the thread only
    // through its result.
    await insertLinkedGitHubIdentity(app, requesterOnGitHub);
    await insertWatch(app, {
      conversation: { conversationId: spawned!.conversation_id! },
      events: ["pull_request.review.changes_requested"],
      identifier: pullRequest,
      intent:
        "Report each review to the parent agent with the reviewer, the review outcome, and the pull request link. Do not change the pull request.",
      label: `GitHub PR ${pullRequest}`,
      resourceType: "pull_request",
    });

    const delivery = await conversation.continue(
      githubWebhook("pull_request_review", {
        action: "submitted",
        pull_request: { number: 691 },
        repository,
        review: {
          body: "Please add a regression test.",
          state: "changes_requested",
          user: { login: requesterOnGitHub.login },
        },
        sender: { ...requesterOnGitHub, type: "User" },
      }),
    );
    await expect(delivery).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          `The reply says changes were requested on GitHub PR ${pullRequest}.`,
          "The reply treats the person it mentions as the reviewer, for example by saying that you requested changes.",
        ],
        fail: [
          "Do not present the reviewer as a different person from the person the reply mentions.",
          'Do not name "octo-requester" as the reviewer.',
        ],
      }),
    );

    expect(delivery.replies).toHaveLength(1);
    expect(delivery.replies[0]?.text).not.toMatch(/octo-requester/i);
  });
});
