import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GITHUB_PULL_REQUEST_ACTION_SYNC_TASK } from "../src/webhooks/pull-request-action";
import { createGitHubFixture } from "./github-db";
import { mswServer } from "./msw";
import { createPluginHarness } from "./plugin-harness";
import {
  SUBJECT,
  PULL_URL,
  mockGitHub,
  requesterUsers,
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
  reviewSubmitted,
} from "./pull-request-webhooks";

describe("next action item", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adds one notice for the requester while the pull request is ready, and closes it when that stops", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const errors: string[] = [];
    const failures = { close: 0 };
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      // The required check has not reported, so no one asks the requester.
      requiredChecks: ["test"],
      reviews: [],
      state: "open",
      title: "feat(inbox): Add the Inbox notice",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, errors, failures);

      // The repo requires a review, and no one approved it yet.
      await webhook.handler(checkSuiteCompleted());
      expect(calls).toEqual([]);
      expect(requests).toEqual(["pull", "rules"]);

      // The change request is on the older page of reviews.
      github.reviews = [
        { state: "CHANGES_REQUESTED", user: { login: "reviewer" } },
        ...Array.from({ length: 100 }, () => ({
          state: "COMMENTED",
          user: { login: "reviewer" },
        })),
        { state: "APPROVED", user: { login: "Reviewer" } },
      ];
      github.mergeableStates = ["clean"];
      await webhook.handler(reviewSubmitted("approved"));
      const notice = {
        conversationId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: {
          // The approval gives the requester the merge ask, so it pushes.
          askedIdentityIds: ["identity-requester"],
          assigneeIdentityIds: ["identity-requester"],
          // "Ready to merge" says all of it, so the text is only the link.
          body: PULL_URL,
          subject: SUBJECT,
          // The Inbox reads the title of the pull request from GitHub.
          ask: "Ready to merge",
          // The merge is the requester's step, so the item waits on them.
          waitsOnAssignees: true,
        },
      };
      expect(calls).toEqual([notice]);

      // Repeat events while it stays ready add nothing.
      await webhook.handler(checkSuiteCompleted());
      await webhook.handler(reviewSubmitted("approved"));
      expect(calls).toEqual([notice]);

      // GitHub has not computed the merge state after a push. Two reads
      // stay unknown, so nothing changes, and a later event decides. The
      // older page of reviews still loads, for a change request by the
      // requester.
      requests.length = 0;
      github.mergeableStates = [null, "unknown"];
      await webhook.handler(pullRequestAction("synchronize"));
      expect(requests).toEqual(["pull", "pull", "reviews"]);
      expect(calls).toEqual([notice]);

      // The second read has the merge state: the new checks still run.
      github.mergeableStates = ["unknown", "blocked"];
      await webhook.handler(checkSuiteCompleted());
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The pull request is no longer ready to merge.",
          status: "dismissed",
        },
        kind: "close",
      });

      // Two webhooks run at the same time. The first reads "clean", but its
      // read is slow. The second reads "blocked". The second waits for the
      // first, so the notice ends closed, as GitHub's latest state says.
      let release!: () => void;
      github.holdNextPullRead = new Promise((resolve) => {
        release = resolve;
      });
      github.mergeableStates = ["clean", "blocked"];
      const slow = webhook.handler(checkSuiteCompleted());
      const fast = webhook.handler(checkSuiteCompleted());
      await new Promise((resolve) => setTimeout(resolve, 100));
      release();
      await Promise.all([slow, fast]);
      expect(calls.slice(-2).map((call) => call.kind)).toEqual([
        "upsert",
        "close",
      ]);

      github.mergeableStates = ["clean"];
      await webhook.handler(checkSuiteCompleted());
      expect(calls.at(-1)).toEqual(notice);

      // With auto-merge on, GitHub merges it, so the notice closes. Turning
      // auto-merge off brings the notice back.
      github.autoMerge = true;
      await webhook.handler(pullRequestAction("auto_merge_enabled"));
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "Auto-merge is on.",
          status: "dismissed",
        },
        kind: "close",
      });
      github.autoMerge = false;
      await webhook.handler(pullRequestAction("auto_merge_disabled"));
      expect(calls.at(-1)).toEqual(notice);

      github.merged = true;
      github.state = "closed";
      // Each merge delivery closes the notice before its check, and both
      // closes fail. The check's close fails too. A webhook that arrives
      // during the failed check is not lost: the check runs again and
      // closes the notice.
      failures.close = 3;
      let releaseMerge!: () => void;
      github.holdNextPullRead = new Promise((resolve) => {
        releaseMerge = resolve;
      });
      const failing = webhook.handler(pullRequestAction("closed", true));
      const queued = webhook.handler(pullRequestAction("closed", true));
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseMerge();
      await Promise.all([failing, queued]);
      expect(errors).toEqual([
        "GitHub ended pull request change failed: Error",
        "GitHub ended pull request change failed: Error",
        "GitHub pull request action failed: Error",
      ]);
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The pull request merged.",
          status: "done",
        },
        kind: "close",
      });
      expect(calls.map((call) => call.kind)).toEqual([
        "upsert",
        "close",
        "upsert",
        "close",
        "upsert",
        "close",
        "upsert",
        "close",
      ]);
      expect(errors).toHaveLength(3);
    } finally {
      await fixture.close();
    }
  });

  it("asks the requester to review and merge a pull request that GitHub can merge with no review", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [],
      state: "open",
    };
    const requests: string[] = [];
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);

      // The repo requires no review, so GitHub says that it can merge. A
      // pending review request still comes first. A request for a team
      // waits on the team, but asks nothing of the requester, so Junior asks
      // for the requester's review too.
      github.requestedTeams = ["reviewers"];
      await webhook.handler(pullRequestAction("review_requested"));
      expect(requests).toContain("request Requester");
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);
      github.requestedTeams = [];

      // With no request left, the same item asks to review and merge.
      github.requestedReviewers = [];
      await webhook.handler(pullRequestAction("review_request_removed"));
      expect(calls.slice(1)).toMatchObject([
        {
          kind: "upsert",
          notice: {
            body: `GitHub says that #946 can merge with no review. Review it, then merge it.\n\n${PULL_URL}`,
            subject: SUBJECT,
            ask: "Ready to merge",
            waitsOnAssignees: true,
          },
        },
      ]);

      // The approval keeps the same action. The item shows each check's
      // read, so its text now says that the pull request is approved, and
      // it asks nobody again.
      github.reviews = [{ state: "APPROVED", user: { login: "requester" } }];
      await webhook.handler(
        reviewSubmitted("approved", { login: "requester" }),
      );
      expect(calls.slice(2)).toMatchObject([
        {
          kind: "upsert",
          notice: {
            askedIdentityIds: [],
            body: PULL_URL,
            ask: "Ready to merge",
          },
        },
      ]);

      // A change request by any reviewer ends the merge.
      github.reviews.push({
        state: "CHANGES_REQUESTED",
        user: { login: "someone-else" },
      });
      await webhook.handler(reviewSubmitted("changes_requested"));
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The pull request is no longer ready to merge.",
          status: "dismissed",
        },
        kind: "close",
      });
    } finally {
      await fixture.close();
    }
  });

  it("asks for the review, not the merge, when a draft that GitHub can merge becomes ready", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls).handler(
        pullRequestAction("ready_for_review"),
      );
      expect(requests).toContain("request Requester");
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("closes the merge conflict notice when the conflict is gone", async () => {
    const fixture = await createGitHubFixture();
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["dirty"],
      merged: false,
      requestedReviewers: [],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const closes: string[] = [];
      const webhook = route(fixture, [], [], { close: 0 }, closes);
      const conflictCloses = () =>
        closes.filter((key) => key.startsWith("merge_conflict:"));
      await webhook.handler(checkSuiteCompleted());
      expect(conflictCloses()).toEqual([]);

      github.mergeableStates = ["blocked"];
      await webhook.handler(checkSuiteCompleted());
      expect(conflictCloses()).toEqual(["merge_conflict:1001"]);
    } finally {
      await fixture.close();
    }
  });

  it("changes the same item from the review ask to the merge ask", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      // Requests for other people or for a team do not wait on the requester.
      requestedReviewers: ["someone-else"],
      // The required check has not reported, so no one asks the requester.
      requiredChecks: ["test"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const otherCloses: string[] = [];
      const webhook = route(fixture, calls, [], { close: 0 }, otherCloses);
      await webhook.handler(pullRequestAction("review_requested"));
      expect(calls).toEqual([]);
      // Each check closes the merge conflict notice of a pull request with
      // no conflict.
      expect(otherCloses).toEqual(["merge_conflict:1001"]);

      // The GitHub login matches the requester's linked account in any case.
      // A new pull request often has no merge state yet, and the review ask
      // does not wait for it.
      github.requestedReviewers = ["requester"];
      github.mergeableStates = [null];
      await webhook.handler(pullRequestAction("review_requested"));
      const review = {
        conversationId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: {
          askedIdentityIds: ["identity-requester"],
          assigneeIdentityIds: ["identity-requester"],
          body: PULL_URL,
          subject: SUBJECT,
          ask: "Review requested",
          waitsOnAssignees: true,
        },
      };
      expect(calls).toEqual([review]);

      github.requestedReviewers = [];
      github.mergeableStates = ["blocked"];
      await webhook.handler(pullRequestAction("review_request_removed"));
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          subject: SUBJECT,
          reason: "The review request ended.",
          status: "done",
        },
        kind: "close",
      });

      // GitHub does not send a new request on reopen. The reopen reads the
      // reviewers that are still requested.
      github.requestedReviewers = ["Requester"];
      await webhook.handler(pullRequestAction("reopened"));
      expect(calls.at(-1)).toEqual(review);

      // Someone else approves, and GitHub can merge it. GitHub still asks
      // the requester, so the item still asks for the review.
      github.mergeableStates = ["clean"];
      github.reviews = [{ state: "APPROVED", user: { login: "someone-else" } }];
      await webhook.handler(reviewSubmitted("approved"));
      expect(calls).toHaveLength(3);

      // The requester's review ends the request. The requester merges or
      // reviews, not both, so the same item now asks for the merge.
      github.requestedReviewers = [];
      github.reviews.push({ state: "COMMENTED", user: { login: "requester" } });
      await webhook.handler(
        reviewSubmitted("commented", { login: "requester" }),
      );
      expect(calls.at(-1)).toMatchObject({
        kind: "upsert",
        notice: {
          askedIdentityIds: ["identity-requester"],
          subject: SUBJECT,
          ask: "Ready to merge",
        },
      });
      expect(calls).toHaveLength(4);
    } finally {
      await fixture.close();
    }
  });

  it("keeps one item for every requested reviewer, pushes only the newly asked one, and drops a reviewer who reviews", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["Alice"],
      // The required check has not passed, so Junior does not ask the
      // requester yet (`inLimbo`).
      requiredChecks: ["test"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], undefined, {
        alice: "identity-alice",
        bob: "identity-bob",
      });
      const upsert = (asked: string[], assignees: string[]) => ({
        conversationId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: expect.objectContaining({
          askedIdentityIds: asked,
          assigneeIdentityIds: assignees,
          subject: SUBJECT,
          ask: "Review requested",
        }),
      });
      await webhook.handler(
        pullRequestAction("review_requested", false, "Alice"),
      );
      expect(calls).toEqual([upsert(["identity-alice"], ["identity-alice"])]);

      // A second request adds Bob to the same item and pushes only to him.
      github.requestedReviewers = ["Alice", "bob"];
      await webhook.handler(
        pullRequestAction("review_requested", false, "bob"),
      );
      expect(calls.at(-1)).toEqual(
        upsert(["identity-bob"], ["identity-alice", "identity-bob"]),
      );

      // Other events change nothing and push nobody.
      await webhook.handler(checkSuiteCompleted());
      expect(calls).toHaveLength(2);

      // Alice reviews, so GitHub no longer requests her review. She leaves
      // the item, and Bob stays on it with no new push.
      github.requestedReviewers = ["bob"];
      github.reviews = [{ state: "COMMENTED", user: { login: "Alice" } }];
      await webhook.handler(reviewSubmitted("commented", { login: "Alice" }));
      expect(calls.at(-1)).toEqual(upsert([], ["identity-bob"]));

      // Bob reviews too. Nobody has an ask, so the item closes.
      github.requestedReviewers = [];
      await webhook.handler(reviewSubmitted("approved", { login: "bob" }));
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        input: {
          reason: "The review request ended.",
          status: "done",
          subject: SUBJECT,
        },
        kind: "close",
      });
    } finally {
      await fixture.close();
    }
  });

  it("asks both reviewers when their review requests arrive together", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["Alice", "bob"],
      // The required check has not passed, so Junior does not ask the
      // requester yet (`inLimbo`).
      requiredChecks: ["test"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls, [], { close: 0 }, [], undefined, {
        alice: "identity-alice",
        bob: "identity-bob",
      });
      // GitHub sends one webhook per reviewer. Bob's arrives while Alice's
      // checks, so Alice's check asks him in its next read.
      let release!: () => void;
      github.holdNextPullRead = new Promise((resolve) => {
        release = resolve;
      });
      const first = webhook.handler(
        pullRequestAction("review_requested", false, "Alice"),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      const second = webhook.handler(
        pullRequestAction("review_requested", false, "bob"),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      await Promise.all([first, second]);
      const asked = calls.flatMap((call) =>
        call.kind === "upsert"
          ? (call.notice as { askedIdentityIds: string[] }).askedIdentityIds
          : [],
      );
      expect(asked.sort()).toEqual(["identity-alice", "identity-bob"]);
      expect(calls.at(-1)).toEqual({
        conversationId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: expect.objectContaining({
          assigneeIdentityIds: ["identity-alice", "identity-bob"],
        }),
      });
    } finally {
      await fixture.close();
    }
  });

  it("asks the requester to review a draft and mark it ready, then to review it", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      // The repo leaves drafts for a person to mark ready.
      agentsMd: "A person marks drafts ready.",
      draft: true,
      mergeableStates: ["draft"],
      merged: false,
      // Junior kept the draft for the requester and asked only them.
      requestedReviewers: ["requester"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      const upsert = (body?: string) => ({
        conversationId: "slack:C123:1712345.0001",
        kind: "upsert",
        notice: {
          askedIdentityIds: ["identity-requester"],
          assigneeIdentityIds: ["identity-requester"],
          body: body ? `${body}\n\n${PULL_URL}` : PULL_URL,
          subject: SUBJECT,
          ask: "Review requested",
          waitsOnAssignees: true,
        },
      });
      await webhook.handler(pullRequestAction("review_requested"));
      expect(calls).toEqual([
        upsert("#946 is a draft. Review it, then mark it ready for review."),
      ]);

      // The requester approves it, but AGENTS.md keeps it a draft. The same
      // item now gives the one step left.
      github.requestedReviewers = [];
      github.reviews = [{ state: "APPROVED", user: { login: "requester" } }];
      await webhook.handler(
        reviewSubmitted("approved", { login: "requester" }),
      );
      expect(calls.at(-1)).toEqual(
        upsert("You approved #946. Mark it ready for review."),
      );

      // A comment after the approval does not undo it: the item stays.
      const count = calls.length;
      github.reviews.push({ state: "COMMENTED", user: { login: "requester" } });
      await webhook.handler(
        reviewSubmitted("commented", { login: "requester" }),
      );
      expect(calls).toHaveLength(count);

      // GitHub asks them again before they mark it ready. Once it is
      // ready, the review ask says it all, so the item has only the link.
      github.requestedReviewers = ["requester"];
      github.reviews = [];
      github.draft = false;
      github.mergeableStates = ["blocked"];
      await webhook.handler(pullRequestAction("ready_for_review"));
      expect(calls.at(-1)).toEqual(upsert());
      expect(calls).toHaveLength(3);
    } finally {
      await fixture.close();
    }
  });

  it("drops the requester's review ask when they mark the draft ready", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      draft: true,
      mergeableStates: ["draft"],
      merged: false,
      requestedReviewers: ["requester"],
      reviewRequests: [{ at: "2026-07-02T10:00:00Z", login: "requester" }],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(pullRequestAction("review_requested"));
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);

      // GitHub still asks for their review until Junior removes it.
      github.draft = false;
      github.mergeableStates = ["blocked"];
      github.readiedForReview = [
        { actor: "requester", at: "2026-07-02T11:00:00Z" },
      ];
      await webhook.handler(pullRequestAction("ready_for_review"));
      expect(calls.slice(1)).toMatchObject([
        { input: { reason: "The review request ended." }, kind: "close" },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("reuses one installation token for later webhooks", async () => {
    const fixture = await createGitHubFixture();
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      // The requester commented, so no one asks them for a review.
      comments: [{ at: "2026-07-02T11:00:00Z", login: "Requester" }],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    let minted = 0;
    mswServer.use(
      http.post(
        "https://api.github.com/app/installations/456/access_tokens",
        () => {
          minted += 1;
          return HttpResponse.json({
            expires_at: "2027-01-01T00:00:00.000Z",
            token: "installation-token",
          });
        },
      ),
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      // Review requests sync in the webhook, so its token is the one reused.
      const webhook = route(fixture, []);
      await webhook.handler(
        reviewRequested(github, "Ana", "2026-07-02T12:00:00.000Z"),
      );
      await webhook.handler(
        reviewRequested(github, "Ben", "2026-07-02T12:01:00.000Z"),
      );
      expect(requests).toEqual(["pull", "pull"]);
      expect(minted).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("logs a GraphQL error that a retry cannot fix", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const errors: string[] = [];
    mockGitHub(
      {
        draft: false,
        mergeableStates: ["clean"],
        merged: false,
        reviews: [],
        state: "open",
      },
      [],
    );
    // GitHub reports GraphQL errors with HTTP 200 and no data.
    mswServer.use(
      http.post("https://api.github.com/graphql", () =>
        HttpResponse.json({
          errors: [
            {
              message: "Could not resolve to a Repository.",
              type: "NOT_FOUND",
            },
          ],
        }),
      ),
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      // A close syncs in the webhook, which logs the failure.
      await route(fixture, calls, errors).handler(pullRequestAction("closed"));
      expect(errors).toEqual([
        "GitHub pull request action failed: GitHubGraphqlError",
      ]);
      expect(calls).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("syncs again in a task after the rate limit resets, because GitHub does not send the webhook again", async () => {
    const fixture = await createGitHubFixture();
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["Requester"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    const resetAt = Math.floor(Date.now() / 1000) + 600;
    mswServer.use(
      http.post(
        "https://api.github.com/graphql",
        () =>
          HttpResponse.json({
            errors: [
              {
                message:
                  "API rate limit already exceeded for installation ID 456.",
                type: "RATE_LIMIT",
              },
            ],
          }),
        { once: true },
      ),
      http.get("https://api.github.com/rate_limit", () =>
        HttpResponse.json({
          resources: {
            graphql: { limit: 12500, remaining: 0, reset: resetAt },
          },
        }),
      ),
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const h = createPluginHarness(fixture, requesterUsers);
      // No Watch wants conflicts, so only the sync starts a task.
      h.watches.conflicts = false;

      await h.deliver(
        reviewRequested(github, "Requester", "2026-07-02T12:00:00.000Z"),
      );
      expect(h.notices).toEqual([]);
      expect(h.startedTasks).toEqual([
        {
          delaySeconds: expect.any(Number),
          key: expect.stringMatching(
            /^pull-request-action-sync:getsentry\/junior#946:\d+:0$/,
          ),
          name: GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
          payload: {
            number: 946,
            repositoryFullName: "getsentry/junior",
            restarts: 0,
          },
        },
      ]);
      const delaySeconds = h.startedTasks[0]?.delaySeconds ?? 0;
      expect(delaySeconds).toBeGreaterThanOrEqual(600);
      expect(delaySeconds).toBeLessThanOrEqual(606);

      await h.runStartedTasks();
      expect(h.notices).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          notice: expect.objectContaining({
            subject: SUBJECT,
            ask: "Review requested",
          }),
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("syncs a burst of webhooks on one pull request once, 5 s after its window", async () => {
    const fixture = await createGitHubFixture();
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    vi.useFakeTimers({ now: Date.parse("2026-07-02T12:00:00.000Z") });
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const h = createPluginHarness(fixture, requesterUsers);
      // No Watch wants the suites, so only the next-action sync reads GitHub.
      h.watches.comments = false;
      h.watches.conflicts = false;

      await h.deliver(checkSuiteCompleted());
      vi.setSystemTime(Date.parse("2026-07-02T12:00:02.000Z"));
      await h.deliver(reviewSubmitted("commented"));
      // A comment by someone other than the requester changes nothing.
      await h.deliver(
        commented(github, "issue_comment", {
          at: "2026-07-02T12:00:02Z",
          login: "reviewer",
        }),
      );
      vi.setSystemTime(Date.parse("2026-07-02T12:00:03.000Z"));
      await h.deliver(pullRequestAction("synchronize"));
      vi.setSystemTime(Date.parse("2026-07-02T12:00:04.000Z"));
      await h.deliver(checkSuiteCompleted("failure"));
      expect(requests).toEqual([]);
      const syncs = h.startedTasks.filter(
        (task) => task.name === GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
      );
      // Each suite of the window waits at least 5 s for the sync.
      expect(syncs).toEqual([
        {
          delaySeconds: 10,
          key: expect.stringMatching(
            /^pull-request-action-sync:getsentry\/junior#946:\d+$/,
          ),
          name: GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
          payload: {
            number: 946,
            repositoryFullName: "getsentry/junior",
            restarts: 0,
          },
        },
        expect.objectContaining({ delaySeconds: 8, key: syncs[0]?.key }),
        expect.objectContaining({ delaySeconds: 7, key: syncs[0]?.key }),
        expect.objectContaining({ delaySeconds: 6, key: syncs[0]?.key }),
      ]);

      // The queue keeps one task per key.
      h.startedTasks.splice(0, h.startedTasks.length, ...syncs.slice(0, 1));
      await h.runStartedTasks();
      // The task reads the pull request once for the whole burst.
      expect(requests).toEqual(["pull", "permission Requester"]);
      expect(h.notices).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          notice: expect.objectContaining({ subject: SUBJECT }),
        },
      ]);

      // A suite after the window has its own task.
      vi.setSystemTime(Date.parse("2026-07-02T12:00:05.000Z"));
      await h.deliver(checkSuiteCompleted());
      const later = h.startedTasks.filter(
        (task) => task.name === GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
      );
      expect(later).toHaveLength(1);
      expect(later[0]?.key).not.toBe(syncs[0]?.key);

      // A close syncs in the webhook, so its item ends at once.
      h.startedTasks.length = 0;
      requests.length = 0;
      github.state = "closed";
      await h.deliver(pullRequestAction("closed"));
      expect(h.startedTasks).toEqual([]);
      expect(requests).toEqual(["pull"]);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  it("starts a new sync task when the task hits the rate limit again, because the queue drops a task an hour after it starts", async () => {
    const fixture = await createGitHubFixture();
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["blocked"],
      merged: false,
      requestedReviewers: ["Requester"],
      reviews: [],
      state: "open",
    };
    mockGitHub(github, []);
    const rateLimited = () =>
      http.post(
        "https://api.github.com/graphql",
        () =>
          HttpResponse.json({
            errors: [
              { message: "API rate limit exceeded.", type: "RATE_LIMIT" },
            ],
          }),
        { once: true },
      );
    mswServer.use(
      rateLimited(),
      rateLimited(),
      http.get("https://api.github.com/rate_limit", () =>
        HttpResponse.json({
          resources: {
            graphql: {
              limit: 12500,
              remaining: 0,
              reset: Math.floor(Date.now() / 1000) + 2 * 60 * 60,
            },
          },
        }),
      ),
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const h = createPluginHarness(fixture, requesterUsers);
      // No Watch wants conflicts, so only the sync starts a task.
      h.watches.conflicts = false;

      await h.deliver(
        reviewRequested(github, "Requester", "2026-07-02T12:00:00.000Z"),
      );
      // A task message expires 60 minutes after it starts.
      expect(h.startedTasks.map((task) => task.delaySeconds)).toEqual([
        55 * 60,
      ]);

      await h.runStartedTasks();
      expect(h.notices).toEqual([]);
      expect(h.startedTasks).toEqual([
        expect.objectContaining({
          delaySeconds: 55 * 60,
          key: expect.stringMatching(/:1$/),
          payload: {
            number: 946,
            repositoryFullName: "getsentry/junior",
            restarts: 1,
          },
        }),
      ]);

      await h.runStartedTasks();
      expect(h.notices).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          notice: expect.objectContaining({
            subject: SUBJECT,
            ask: "Review requested",
          }),
        },
      ]);
      expect(h.startedTasks).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("reads nothing from GitHub for a pull request with no requester Conversation", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    mockGitHub(
      {
        draft: false,
        mergeableStates: ["clean"],
        merged: false,
        reviews: [{ state: "APPROVED", user: { login: "reviewer" } }],
        state: "open",
      },
      requests,
    );
    try {
      await seedJuniorPullRequest(fixture, null);
      await route(fixture, calls).handler(reviewSubmitted("approved"));
      expect(requests).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
