import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markGitHubReviewAsked } from "../src/pull-request-review-again";
import { createGitHubFixture } from "./github-db";
import { memoryState } from "./plugin-harness";
import {
  SUBJECT,
  PULL_URL,
  markFeedback,
  mockGitHub,
  route,
  seedJuniorPullRequest,
  stubGitHubAppEnv,
  type GitHubState,
  type InboxItemCall,
} from "./pull-request-action-harness";
import {
  checkSuiteCompleted,
  commented,
  pullRequestAction,
  reviewRequested,
  repository,
  reviewSubmitted,
  signedRequest,
} from "./pull-request-webhooks";

describe("review again after a change request", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("checks the next action on a team review request", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    mockGitHub(
      {
        draft: false,
        mergeableStates: ["blocked"],
        merged: false,
        requestedReviewers: ["Requester"],
        reviews: [],
        state: "open",
      },
      [],
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls).handler(
        signedRequest(
          {
            action: "review_requested",
            pull_request: { number: 946, updated_at: "2026-07-02T10:00:00Z" },
            repository,
            requested_reviewer: null,
            requested_team: { slug: "reviewers" },
            sender: { login: "sentry-junior[bot]" },
          },
          "pull_request",
        ),
      );
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("asks the requester again only after Junior marks every comment of their change request, not after a push", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const state = memoryState();
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["Requester"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], state);
      await webhook.handler(pullRequestAction("review_requested"));
      expect(calls.at(-1)).toMatchObject({
        kind: "upsert",
        notice: { ask: "Review requested" },
      });

      github.requestedReviewers = [];
      github.reviews = [
        {
          comments: [401],
          commit_id: "head-1",
          id: 301,
          state: "CHANGES_REQUESTED",
          user: { login: "requester" },
        },
      ];
      await webhook.handler(reviewSubmitted("changes_requested"));
      const ended = {
        threadId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The review request ended.",
          status: "done",
        },
        kind: "close",
      };
      expect(calls.at(-1)).toEqual(ended);

      github.headSha = "head-2";
      requests.length = 0;
      await webhook.handler(pullRequestAction("synchronize"));
      expect(requests).not.toContain("request requester");
      expect(calls.at(-1)).toEqual(ended);

      await markFeedback(state, { id: 301, kind: "review_body" });
      expect(requests).not.toContain("request requester");

      await markFeedback(state, { id: 401, kind: "review" });
      expect(requests).toContain("request requester");
      await webhook.handler(pullRequestAction("review_requested"));
      expect(calls.at(-1)).toEqual({
        threadId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: {
          askedIdentityIds: ["identity-requester"],
          assigneeIdentityIds: ["identity-requester"],
          body: `Every comment on your review is handled.\n\n${PULL_URL}`,
          subject: SUBJECT,
          ask: "Review requested",
          waitsOnAssignees: true,
        },
      });

      github.requestedReviewers = [];
      github.reviews.push({
        commit_id: "head-2",
        id: 302,
        state: "APPROVED",
        user: { login: "requester" },
      });
      await webhook.handler(reviewSubmitted("approved"));
      expect(calls.at(-1)).toEqual(ended);
    } finally {
      await fixture.close();
    }
  });

  it("asks the requester again when Junior answers their change request and marks it addressed, until they reply", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const state = memoryState();
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: [],
      reviews: [
        {
          body: "Why does this need a new table?",
          commit_id: "head-1",
          id: 301,
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-07-02T10:00:00Z",
          user: { login: "requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], state);
      await webhook.handler(
        reviewSubmitted("changes_requested", {
          at: "2026-07-02T10:00:00Z",
          login: "Requester",
        }),
      );
      expect(calls).toEqual([]);

      requests.length = 0;
      await webhook.handler(
        commented(github, "issue_comment", {
          at: "2026-07-02T10:30:00Z",
          login: "someone-else",
        }),
      );
      await webhook.handler(
        commented(github, "issue_comment", {
          at: "2026-07-02T11:00:00Z",
          login: "sentry-junior[bot]",
        }),
      );
      expect(requests).toEqual([]);
      expect(calls).toEqual([]);

      await markFeedback(state, { id: 301, kind: "review_body" });
      expect(requests).toContain("request requester");
      const asked = {
        threadId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: expect.objectContaining({
          body: `Every comment on your review is handled.\n\n${PULL_URL}`,
          ask: "Review requested",
        }),
      };
      await webhook.handler(
        reviewRequested(github, "requester", "2026-07-02T11:00:01Z"),
      );
      expect(calls).toEqual([asked]);

      await webhook.handler(
        commented(github, "pull_request_review_comment", {
          at: "2026-07-02T12:00:00Z",
          login: "Requester",
        }),
      );
      expect(calls.at(-1)).toEqual({
        threadId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The review request ended.",
          status: "done",
        },
        kind: "close",
      });

      await webhook.handler(
        commented(github, "pull_request_review_comment", {
          at: "2026-07-02T13:00:00Z",
          login: "sentry-junior[bot]",
        }),
      );
      expect(calls).toHaveLength(2);

      await markGitHubReviewAsked(
        state,
        { number: 946, repositoryFullName: "getsentry/junior" },
        {
          at: "2026-07-02T14:00:00.000Z",
          reason: "question",
          reviewer: "requester",
        },
      );
      await webhook.handler(
        reviewRequested(github, "requester", "2026-07-02T14:00:01Z"),
      );
      await webhook.handler(pullRequestAction("synchronize"));
      expect(calls.slice(2)).toEqual([
        {
          ...asked,
          notice: expect.objectContaining({
            body: `A comment asks you a question.\n\n${PULL_URL}`,
          }),
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("asks once the last inline comment is marked though GitHub's read lags, and retries a rejected request", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const state = memoryState();
    const github: GitHubState = {
      checks: [{ conclusion: "SUCCESS", name: "test", status: "COMPLETED" }],
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: [],
      requiredChecks: ["test"],
      reviews: [
        {
          body: "",
          comments: [401, 402],
          commit_id: "head-1",
          id: 301,
          state: "CHANGES_REQUESTED",
          user: { login: "requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], state);
      await webhook.handler(reviewSubmitted("changes_requested"));
      await markFeedback(state, { id: 401, kind: "review" });
      expect(requests).not.toContain("request requester");

      github.laggingFeedback = ["comment:402"];
      github.rejectReviewRequests = true;
      await markFeedback(state, { id: 402, kind: "review" });
      expect(requests).toContain("rejected requester");
      expect(requests).not.toContain("request requester");

      github.rejectReviewRequests = false;
      await webhook.handler(checkSuiteCompleted());
      expect(requests).toContain("request requester");
      expect(calls).toEqual([
        {
          threadId: "slack:C123:1712345.0001",
          kind: "upsert",
          notice: expect.objectContaining({
            body: `Every comment on your review is handled.\n\n${PULL_URL}`,
            ask: "Review requested",
          }),
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("replays getsentry/junior#3941: asks again only when every comment of the latest change request is marked and the required checks pass", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = (time: string) => `2026-11-21T${time}Z`;
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const state = memoryState();
    const passing = [
      { conclusion: "SUCCESS", name: "test", status: "COMPLETED" },
    ];
    const pending = [{ conclusion: null, name: "test", status: "IN_PROGRESS" }];
    const github: GitHubState = {
      checks: passing,
      draft: false,
      headSha: "head-1",
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: [],
      requiredChecks: ["test"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    const asks = () =>
      requests.filter((request) => request.startsWith("request "));
    const push = async (headSha: string, time: string) => {
      vi.setSystemTime(new Date(at(time)));
      github.headSha = headSha;
      github.checks = pending;
      await webhook.handler(pullRequestAction("synchronize"));
    };
    const requestChanges = async (
      review: Omit<GitHubState["reviews"][number], "state" | "user">,
      time: string,
    ) => {
      vi.setSystemTime(new Date(at(time)));
      github.reviews.push({
        ...review,
        state: "CHANGES_REQUESTED",
        submitted_at: at(time),
        user: { login: "Requester" },
      });
      await webhook.handler(
        reviewSubmitted("changes_requested", {
          at: at(time),
          login: "Requester",
        }),
      );
    };
    const mark = async (
      target: { id: number; kind: "review" | "review_body" },
      time: string,
      status: "addressed" | "declined" = "addressed",
    ) => {
      vi.setSystemTime(new Date(at(time)));
      await markFeedback(state, target, status);
    };
    const webhook = route(fixture, calls, [], { close: 0 }, [], state);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");

      await requestChanges(
        {
          body: "A few things.",
          comments: [401, 402],
          commit_id: "head-1",
          id: 301,
        },
        "17:48:00",
      );
      await push("head-2", "17:50:00");
      expect(asks()).toEqual([]);
      expect(calls).toEqual([]);

      await mark({ id: 301, kind: "review_body" }, "17:58:00");
      await mark({ id: 401, kind: "review" }, "17:59:00");
      expect(asks()).toEqual([]);

      await push("head-3", "18:01:20");
      await requestChanges(
        { body: "", comments: [403], commit_id: "head-2", id: 302 },
        "18:02:01",
      );
      expect(asks()).toEqual([]);

      await mark({ id: 402, kind: "review" }, "18:05:00");
      expect(asks()).toEqual([]);

      await push("head-4", "18:34:00");
      await mark({ id: 403, kind: "review" }, "18:34:30", "declined");
      expect(asks()).toEqual([]);

      await push("head-5", "18:36:00");
      github.checks = [
        { conclusion: "FAILURE", name: "test", status: "COMPLETED" },
      ];
      await webhook.handler(checkSuiteCompleted("failure"));
      expect(asks()).toEqual([]);
      expect(calls).toEqual([]);

      await push("head-6", "18:45:00");
      expect(asks()).toEqual([]);
      vi.setSystemTime(new Date(at("18:50:00")));
      github.checks = passing;
      await webhook.handler(checkSuiteCompleted());
      expect(asks()).toEqual(["request Requester"]);
      expect(calls).toEqual([
        {
          threadId: "slack:C123:1712345.0001",
          kind: "upsert",
          notice: expect.objectContaining({
            body: `Checks now pass, and every comment is handled.\n\n${PULL_URL}`,
            ask: "Review requested",
          }),
        },
      ]);

      await webhook.handler(
        reviewRequested(github, "Requester", at("18:50:01")),
      );
      await webhook.handler(checkSuiteCompleted());
      expect(asks()).toEqual(["request Requester"]);
      expect(
        calls.filter(
          (call) =>
            call.kind === "upsert" &&
            (call.notice as { askedIdentityIds: string[] }).askedIdentityIds
              .length > 0,
        ),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  it("drops an ask that waits for the checks when the requester comments first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const state = memoryState();
    const github: GitHubState = {
      checks: [{ conclusion: null, name: "test", status: "QUEUED" }],
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: [],
      requiredChecks: ["test"],
      reviews: [
        {
          commit_id: "head-1",
          id: 301,
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-07-02T10:00:00Z",
          user: { login: "requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], state);
      vi.setSystemTime(new Date("2026-07-02T11:00:00Z"));
      await markFeedback(state, { id: 301, kind: "review_body" });
      await webhook.handler(
        commented(github, "issue_comment", {
          at: "2026-07-02T11:05:00Z",
          login: "Requester",
        }),
      );
      github.checks = [
        { conclusion: "SUCCESS", name: "test", status: "COMPLETED" },
      ];
      await webhook.handler(checkSuiteCompleted());
      expect(requests).not.toContain("request requester");
      expect(calls).toEqual([]);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  it.each([
    {
      actor: "Requester",
      expected: [],
      name: "does not ask a requester again who removed a review request that followed their review",
      reviewedAt: "2026-07-02T10:00:00Z",
    },
    {
      actor: "Requester",
      expected: ["request Requester"],
      name: "asks a requester again who removed a review request and then reviewed",
      reviewedAt: "2026-07-02T13:00:00Z",
    },
    {
      actor: "someone-else",
      expected: ["request Requester"],
      name: "asks a requester again whose review request someone else removed",
      reviewedAt: "2026-07-02T10:00:00Z",
    },
    {
      actor: "Requester",
      askedAgainAt: "2026-07-02T13:00:00Z",
      expected: ["request Requester"],
      name: "asks a requester again whom someone asked after they removed a review request",
      reviewedAt: "2026-07-02T10:00:00Z",
    },
  ])("$name", async ({ actor, askedAgainAt, expected, reviewedAt }) => {
    const fixture = await createGitHubFixture();
    const requests: string[] = [];
    const state = memoryState();
    const github: GitHubState = {
      checks: [{ conclusion: null, name: "test", status: "QUEUED" }],
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: [],
      requiredChecks: ["test"],
      reviewRequestRemovals: [
        { actor, at: "2026-07-02T12:00:00Z", login: "Requester" },
      ],
      reviewRequests: ["2026-07-02T11:00:00Z", askedAgainAt]
        .filter((at) => at !== undefined)
        .map((at) => ({ at, login: "Requester" })),
      reviews: [
        {
          commit_id: "head-1",
          id: 301,
          state: "CHANGES_REQUESTED",
          submitted_at: reviewedAt,
          user: { login: "Requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, [], [], { close: 0 }, [], state);
      await markFeedback(state, { id: 301, kind: "review_body" });
      github.checks = [
        { conclusion: "SUCCESS", name: "test", status: "COMPLETED" },
      ];
      await webhook.handler(checkSuiteCompleted());
      expect(
        requests.filter((request) => request.startsWith("request ")),
      ).toEqual(expected);
    } finally {
      await fixture.close();
    }
  });

  it.each([
    {
      name: "an approval",
      reviews: [{ id: 301, state: "APPROVED" }],
      webhookState: "approved" as const,
    },
    {
      autoMerge: true,
      name: "an approval that follows a change request",
      reviews: [
        { id: 301, state: "CHANGES_REQUESTED" },
        { id: 302, state: "APPROVED" },
      ],
      webhookState: "approved" as const,
    },
  ])(
    "does not ask the requester again after $name",
    async ({ autoMerge, reviews, webhookState }) => {
      const fixture = await createGitHubFixture();
      const calls: InboxItemCall[] = [];
      const requests: string[] = [];
      const state = memoryState();
      const github: GitHubState = {
        autoMerge,
        draft: false,
        mergeableStates: ["blocked"],
        merged: false,
        requestedReviewers: [],
        reviews: reviews.map((review) => ({
          ...review,
          commit_id: "head-1",
          submitted_at: "2026-07-02T11:00:00Z",
          user: { login: "requester" },
        })),
        state: "open",
      };
      mockGitHub(github, requests);
      try {
        await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
        const webhook = route(fixture, calls, [], { close: 0 }, [], state);
        await webhook.handler(reviewSubmitted(webhookState));
        await markFeedback(state, { id: 301, kind: "review_body" });
        github.headSha = "head-2";
        await webhook.handler(pullRequestAction("synchronize"));
        expect(requests).not.toContain("request requester");
        expect(calls).toEqual([]);
      } finally {
        await fixture.close();
      }
    },
  );

  it("keeps the question mark while removing the requester's review request closes the item, so the request that follows shows it", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const state = memoryState();
    const github: GitHubState = {
      codeOwners: "* @getsentry/owners",
      draft: true,
      files: ["src/index.ts"],
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["requester"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], state);
      await webhook.handler(
        reviewRequested(github, "requester", "2026-07-02T10:00:00Z"),
      );
      expect(calls).toHaveLength(1);

      await markGitHubReviewAsked(
        state,
        { number: 946, repositoryFullName: "getsentry/junior" },
        {
          at: "2026-07-02T11:00:00.000Z",
          reason: "question",
          reviewer: "requester",
        },
      );
      github.requestedReviewers = [];
      await webhook.handler(pullRequestAction("review_request_removed"));
      expect(calls.at(-1)).toMatchObject({ kind: "close" });

      github.requestedReviewers = ["requester"];
      await webhook.handler(
        reviewRequested(github, "requester", "2026-07-02T11:00:01Z"),
      );
      expect(calls.at(-1)).toMatchObject({
        kind: "upsert",
        notice: {
          body: expect.stringMatching(/^A comment asks you a question\. /),
        },
      });
    } finally {
      await fixture.close();
    }
  });
});
