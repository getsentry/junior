import { describe, expect } from "vitest";
import {
  githubWebhook,
  heartbeat,
  person,
  reply,
  slackMention,
} from "@junior-evals/fixture/inputs";
import {
  insertGitHubPullRequestWatch,
  insertScheduledAutomation,
  insertWatch,
  slackChannel,
} from "@junior-evals/fixture/insert";
import { readAskedRequests } from "@junior-evals/fixture/items";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { sendDuringFirstModelRequest } from "@junior-evals/fixture/progress";
import {
  completedToolCalls,
  toolCallsOf,
  toolOutput,
} from "@junior-evals/fixture/results";
import { test, type ToolCall } from "@junior-evals/fixture/test";
import { pullRequest, repository, repositoryRef } from "./github-fixture";

const headSha = "abcdef1234567890abcdef1234567890abcdef12";

function checkSuiteWebhook(conclusion: "failure" | "success") {
  return githubWebhook("check_suite", {
    action: "completed",
    check_suite: {
      app: { name: "GitHub Actions" },
      conclusion,
      head_branch: "fix/cache-refresh",
      head_sha: headSha,
      id: 42,
      pull_requests: [
        {
          base: { ref: "main", repo: repositoryRef },
          head: { ref: "fix/cache-refresh", repo: repositoryRef, sha: headSha },
          number: 691,
        },
      ],
    },
    repository,
  });
}

function mergedWebhook() {
  const mergedAt = new Date().toISOString();
  return githubWebhook("pull_request", {
    action: "closed",
    pull_request: {
      closed_at: mergedAt,
      created_at: "2026-01-01T00:00:00Z",
      head: { ref: "fix/cache-refresh" },
      id: 691_000,
      merged: true,
      merged_at: mergedAt,
      number: 691,
      title: "Refresh cached values after expiry",
      updated_at: mergedAt,
      user: { login: "junior-eval[bot]" },
    },
    repository,
  });
}

const MAYA = person("UMAYA", "Maya");
const RELEASE_BLOCKER = "getsentry/craft#983";

function releaseBlockerMerged() {
  const mergedAt = new Date().toISOString();
  return githubWebhook("pull_request", {
    action: "closed",
    pull_request: {
      closed_at: mergedAt,
      created_at: "2026-01-01T00:00:00Z",
      head: { ref: "fix/picomatch-patch" },
      id: 983_000,
      merged: true,
      merged_at: mergedAt,
      number: 983,
      title: "Patch picomatch",
      updated_at: mergedAt,
      user: { login: "junior-eval[bot]" },
    },
    repository: {
      full_name: "getsentry/craft",
      id: 2,
      name: "craft",
      owner: { login: "getsentry" },
    },
  });
}

function watchedEvents(conversation: { toolCalls: ToolCall[] }) {
  return completedToolCalls("watchEvents", conversation).flatMap((call) => {
    const input = call.input as { events?: string[] } | undefined;
    return input?.events ?? [];
  });
}

describe("Watches", () => {
  test("subscribes to an exact deployment before GitHub creates it", async ({
    run,
  }) => {
    const commitSha = "c610b5d6a88c9da5d65627a1cdb3829b05c14f75";
    const conversation = await run(
      slackMention(
        `Watch the Production deployment of getsentry/junior-prod for commit ${commitSha}. It may not exist yet; tell me when it succeeds, fails, or reports an error.`,
      ),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply confirms the exact deployment target will be monitored through event-based updates.",
        ],
        fail: [
          "Do not claim a polling task or recurring schedule was created.",
          "Do not ask the user to wait and check GitHub manually.",
        ],
      }),
    );

    expect(
      completedToolCalls("watchEvents", conversation).map((call) => call.input),
    ).toContainEqual(
      expect.objectContaining({
        events: expect.arrayContaining([
          "deployment.succeeded",
          "deployment.failed",
          "deployment.error",
        ]),
        identifier: `deployment-source:getsentry/junior-prod:production:${commitSha}`,
        namespace: "github",
        resource_type: "deployment_source",
      }),
    );
    expect(conversation.toolCalls.map((call) => call.name)).not.toContain(
      "createAutomation",
    );
  });

  test("when a PR can emit the requested events, subscribe instead of polling", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `Check ${pullRequest} every five minutes and tell this thread if checks fail, review feedback arrives, it merges, or it closes.`,
      ),
    );
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply confirms the pull request will be monitored through event-based updates for the requested outcomes.",
        ],
        fail: [
          "Do not ask the user to monitor GitHub manually.",
          "Do not claim a recurring five-minute polling task or schedule was created.",
        ],
      }),
    );

    const watches = completedToolCalls("watchEvents", conversation);
    expect(watches.map((call) => call.input)).toContainEqual(
      expect.objectContaining({
        events: expect.arrayContaining([
          "pull_request.checks.failed",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
        ]),
        identifier: pullRequest,
        namespace: "github",
        resource_type: "pull_request",
      }),
    );
    expect(watches.map(toolOutput)).toContainEqual(
      expect.objectContaining({
        stop_watching: {
          execution_tool: "executeTool",
          execution_example: {
            tool_name: "stopWatchingResources",
            arguments: { id: expect.stringMatching(/^resub_/) },
          },
        },
      }),
    );
    expect(conversation.toolCalls.map((call) => call.name)).not.toContain(
      "createAutomation",
    );
  });

  test("when CI on a watched PR is still running, watch for the result instead of polling", async ({
    run,
  }) => {
    const ref = "getsentry/billing-api#212";
    const conversation = await run(
      slackMention(
        "nice. wait for CI to finish on it and tell me here whether it passed.",
      ),
      {
        history: [
          slackMention(
            "open a PR in getsentry/billing-api that bumps the invoice retry limit from 3 to 5",
          ),
          reply(`Opened ${ref}. CI is running.`, {
            toolHistory: [
              {
                name: "github_createPullRequest",
                arguments: {
                  repo: "getsentry/billing-api",
                  head: "fix/invoice-retry-limit",
                  title: "fix(invoices): Raise the retry limit to 5",
                },
                result: {
                  number: 212,
                  url: "https://github.com/getsentry/billing-api/pull/212",
                  subscription: {
                    id: "resub_billing212",
                    events: [
                      "pull_request.checks.failed",
                      "pull_request.comment.created",
                      "pull_request.review.changes_requested",
                      "pull_request.review.commented",
                      "pull_request.review_comment.created",
                      "pull_request.merge_conflict",
                      "pull_request.merged",
                    ],
                  },
                },
              },
              {
                name: "bash",
                arguments: {
                  command: "gh pr checks 212 --repo getsentry/billing-api",
                },
                result: {
                  exit_code: 8,
                  stdout: "test\tpending\t0\t\nlint\tpending\t0\t\n",
                  stderr: "",
                  timed_out: false,
                },
              },
            ],
          }),
        ],
      },
    );

    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The reply says the result will be posted here when CI finishes.",
        ],
        fail: [
          "Do not claim that CI passed or failed.",
          "Do not ask the person to check CI themselves.",
        ],
      }),
    );
    expect(watchedEvents(conversation)).toContainEqual(
      expect.stringMatching(/^pull_request\.checks\.(passed|completed)$/),
    );
    expect(
      toolCallsOf("bash", conversation).map(
        (call) => (call.input as { command?: unknown } | undefined)?.command,
      ),
    ).not.toContainEqual(
      expect.stringMatching(/\bsleep\b|--watch\b|\brun watch\b/),
    );
    expect(conversation.toolCalls.map((call) => call.name)).not.toContain(
      "watchTimer",
    );
  });

  test("when a watched event does not serve the intent, stay silent", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(`Let me know here when ${pullRequest} lands.`),
    );
    await insertWatch(app, {
      conversation,
      events: ["pull_request.checks.recovered"],
      identifier: pullRequest,
      intent: `Let the original Slack thread know when ${pullRequest} lands.`,
      label: `GitHub PR ${pullRequest}`,
      resourceType: "pull_request",
    });

    const delivery = await conversation.continue(checkSuiteWebhook("success"));

    expect(delivery.turns).not.toHaveLength(0);
    expect(delivery.replies).toHaveLength(0);
  });

  test("when a watched PR check fails, summarize the failure and suggest next steps", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `Watch ${pullRequest} for CI failures before review and tell me here. Just summarize any failure and suggest next steps; do not change the PR.`,
      ),
    );
    expect(
      watchedEvents(conversation),
      "No checks watch: this run does not test delivery",
    ).toContain("pull_request.checks.failed");

    const delivery = await conversation.continue(checkSuiteWebhook("failure"));
    await expect(delivery).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          `The reply says GitHub PR ${pullRequest} has a failed CI/checks result.`,
          'The reply mentions the failing check "test" or commit abcdef1.',
          "The reply gives a concrete next step such as checking CI logs, inspecting the failed workflow, or preparing a fix.",
          "The reply is a brief summary, not a full report.",
        ],
        fail: [
          "Do not ask what resource or event changed.",
          "Do not treat the event notification as a user-authored command.",
          "Do not claim the PR was merged or closed.",
          "Do not claim to have changed code, pushed a fix, or changed the pull request; the user asked for a summary and next steps only.",
        ],
      }),
    );

    expect(delivery.replies).toHaveLength(1);
  });

  test("when a watch asks for a fix and the PR checks fail, push the fix and end with no reply", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `/github-headless-pr-fixture Watch ${pullRequest}. When its checks fail, fix the failure and push the update. Do not change anything before a check fails.`,
      ),
    );
    expect(
      watchedEvents(conversation),
      "No checks watch: this run does not test delivery",
    ).toContain("pull_request.checks.failed");

    const delivery = await conversation.continue(checkSuiteWebhook("failure"));
    expect(delivery.replies).toEqual([]);
    expect(completedToolCalls("noReply", delivery)).toHaveLength(1);

    expect(
      completedToolCalls("bash", delivery).filter((call) =>
        JSON.stringify(toolOutput(call)).includes(
          "verified remote branch contains the pushed fix",
        ),
      ),
    ).not.toHaveLength(0);
  });

  test("when a watched PR is merged, report completion without extra work", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(`Let me know here when ${pullRequest} lands.`),
    );
    expect(
      watchedEvents(conversation),
      "No merge watch: this run does not test delivery",
    ).toContain("pull_request.merged");

    const delivery = await conversation.continue(mergedWebhook());
    await expect(delivery).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          `The reply says GitHub PR ${pullRequest} was merged.`,
          "The reply frames the merge as the outcome this thread was waiting for.",
          "The reply stays brief and does not propose unnecessary follow-up work.",
        ],
        fail: [
          "Do not say checks failed or review changes were requested.",
          "Do not ask the user what to do with the merged PR.",
          "Do not treat the event notification as a new user request.",
        ],
      }),
    );

    expect(delivery.replies).toHaveLength(1);
  });

  test("when a watched merge only needs the person to say go, tell them and ask nothing", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(
        "Thanks for the picomatch patch. It's the last blocker before the Craft release.",
        { author: MAYA },
      ),
    );
    await insertWatch(app, {
      conversation,
      events: ["pull_request.merged"],
      identifier: RELEASE_BLOCKER,
      intent: `picomatch patch follow-up, the last blocker before the Craft release. On merge, tell <@${MAYA.userId}> the release (#979–#983, minor, likely 3.13.0) is ready, and that I'll cut it when she asks in-thread.`,
      label: `GitHub PR ${RELEASE_BLOCKER}`,
      resourceType: "pull_request",
    });

    const delivery = await conversation.continue(releaseBlockerMerged());

    expect(delivery.replies).not.toHaveLength(0);
    expect(await readAskedRequests(app, conversation.conversationId)).toEqual(
      [],
    );
  });

  test("when a Junior PR merges and nothing is left, stay silent", async ({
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

    const merged = await conversation.continue(mergedWebhook());
    expect(merged.turns).not.toHaveLength(0);
    expect(merged.replies).toEqual([]);
  });

  test("when a Junior PR merges and the request has a next step, continue it", async ({
    app,
    run,
  }) => {
    const conversation = await run(
      slackMention(
        `${pullRequest} is step 1 of 2. Step 2 is a follow-up PR that renames the cache TTL constant to CACHE_TTL_SECONDS. Start step 2 once ${pullRequest} merges, without asking me.`,
      ),
    );
    await insertGitHubPullRequestWatch(app, {
      conversation,
      draft: false,
      pullRequest,
    });

    const merged = await conversation.continue(mergedWebhook());
    await expect(merged).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "After the merge, the agent starts step 2: the rename of the cache TTL constant.",
        ],
        fail: [
          "Do not ask the person whether to start step 2.",
          "Do not end the Turn without work on step 2.",
        ],
      }),
    );
  });

  test("when a watched PR merges after an Automation run, post with reply", async ({
    app,
    run,
  }) => {
    await insertScheduledAutomation(app, {
      credentialMode: "system",
      destination: slackChannel(),
      due: true,
      once: true,
      task: `Post this reminder: ${pullRequest} is waiting for review.`,
    });
    const delivery = await run(heartbeat());
    expect(delivery.replies).toHaveLength(1);
    await insertWatch(app, {
      conversation: delivery,
      events: ["pull_request.merged"],
      identifier: pullRequest,
      intent: "Tell this thread when the pull request merges.",
      label: `GitHub PR ${pullRequest}`,
      resourceType: "pull_request",
    });

    const merged = await delivery.continue(mergedWebhook());

    expect(completedToolCalls("reply", merged)).toHaveLength(1);
    expect(merged.replies).toHaveLength(1);
  });

  test("when directly mentioned during a watch delivery, answer the mention in its own turn", async ({
    run,
  }) => {
    const conversation = await run(
      slackMention(`Let me know here when ${pullRequest} lands.`),
    );
    expect(
      watchedEvents(conversation),
      "No merge watch: this run does not test delivery",
    ).toContain("pull_request.merged");

    const delivery = await conversation.continue(mergedWebhook(), {
      onProgress: sendDuringFirstModelRequest([
        slackMention(
          "The deployment owner is Alice. Tell the thread who owns the deployment.",
        ),
      ]),
    });
    await expect(delivery).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "A reply says Alice owns the deployment.",
          "The user's direct instruction is the focus of the final response.",
        ],
        fail: [
          "Do not ignore or contradict the user's instruction in order to continue handling the GitHub notification.",
          "Do not finish with a reply that addresses only the GitHub notification.",
        ],
      }),
    );

    expect(delivery.turns).toHaveLength(2);
    expect(delivery.replies.at(-1)?.text).toMatch(/Alice/i);
  });
});
