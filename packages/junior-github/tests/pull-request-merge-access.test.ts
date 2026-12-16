import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitHubFixture } from "./github-db";
import {
  SUBJECT,
  mockGitHub,
  route,
  seedJuniorPullRequest,
  stubGitHubAppEnv,
  type GitHubState,
  type InboxItemCall,
} from "./pull-request-action-harness";
import {
  checkSuiteCompleted,
  pullRequestAction,
  reviewSubmitted,
} from "./pull-request-webhooks";

describe("merge ask access", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives no merge ask to a requester without write access, and asks for their review instead", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      permissions: { Requester: "read" },
      reviews: [],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);

      await webhook.handler(checkSuiteCompleted());
      expect(requests).toContain("request Requester");
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);

      github.requestedReviewers = [];
      github.reviews = [
        {
          state: "APPROVED",
          submitted_at: "2026-07-02T12:00:00.000Z",
          user: { login: "Requester" },
        },
      ];
      await webhook.handler(
        reviewSubmitted("approved", { login: "Requester" }),
      );
      await webhook.handler(checkSuiteCompleted());
      expect(calls.slice(1)).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          input: {
            subject: SUBJECT,
            reason: "The review request ended.",
            status: "done",
          },
          kind: "close",
        },
      ]);
      expect(
        requests.filter((request) => request.startsWith("permission")),
      ).toEqual(["permission Requester"]);
    } finally {
      await fixture.close();
    }
  });

  it("closes a merge ask when the requester has no write access", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [
        {
          state: "APPROVED",
          submitted_at: "2026-07-02T12:00:00.000Z",
          user: { login: "Requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls).handler(checkSuiteCompleted());
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);

      github.permissions = { Requester: "read" };
      await route(fixture, calls).handler(checkSuiteCompleted());
      expect(calls.slice(1)).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          input: {
            subject: SUBJECT,
            reason: "Only a person with write access can merge it.",
            status: "dismissed",
          },
          kind: "close",
        },
      ]);
    } finally {
      await fixture.close();
    }
  });
});

describe("merge ask above an open base", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("closes a merge ask once the pull request below it opens", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const github: GitHubState = {
      baseRefName: "feat/base",
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [
        {
          state: "APPROVED",
          submitted_at: "2026-07-02T12:00:00.000Z",
          user: { login: "Requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, []);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);

      github.openPullRequestHeads = ["feat/base"];
      await webhook.handler(checkSuiteCompleted());
      expect(calls.slice(1)).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          input: {
            subject: SUBJECT,
            reason: "It merges after the pull request below it.",
            status: "dismissed",
          },
          kind: "close",
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("asks to merge only once the base merges and GitHub retargets the pull request", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const github: GitHubState = {
      baseRefName: "feat/base",
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      openPullRequestHeads: ["feat/base"],
      reviews: [
        {
          state: "APPROVED",
          submitted_at: "2026-07-02T12:00:00.000Z",
          user: { login: "Requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      expect(calls).toEqual([]);

      requests.length = 0;
      await webhook.handler(
        pullRequestAction("edited", false, undefined, {
          title: { from: "Old title" },
        }),
      );
      expect(requests).not.toContain("pull");

      github.baseRefName = "main";
      github.openPullRequestHeads = [];
      await webhook.handler(
        pullRequestAction("edited", false, undefined, {
          base: { ref: { from: "feat/base" }, sha: { from: "base-1" } },
        }),
      );
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("asks to merge into the default branch when an open pull request syncs it elsewhere", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    mockGitHub(
      {
        draft: false,
        mergeableStates: ["clean"],
        merged: false,
        openPullRequestHeads: ["main"],
        reviews: [
          {
            state: "APPROVED",
            submitted_at: "2026-07-02T12:00:00.000Z",
            user: { login: "Requester" },
          },
        ],
        state: "open",
      },
      [],
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls).handler(checkSuiteCompleted());
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);
    } finally {
      await fixture.close();
    }
  });
});

describe("merge ask in the merge queue", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("closes the merge ask while the pull request is queued, and asks again when it leaves the queue", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const github: GitHubState = {
      draft: false,
      mergeableStates: ["clean"],
      merged: false,
      reviews: [
        {
          state: "APPROVED",
          submitted_at: "2026-07-02T12:00:00.000Z",
          user: { login: "Requester" },
        },
      ],
      state: "open",
    };
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);

      github.inMergeQueue = true;
      await webhook.handler(pullRequestAction("enqueued"));
      expect(calls.slice(1)).toEqual([
        {
          conversationId: "slack:C123:1712345.0001",
          input: {
            subject: SUBJECT,
            reason: "It is in the merge queue.",
            status: "done",
          },
          kind: "close",
        },
      ]);

      github.inMergeQueue = false;
      github.mergeQueueRemoval = {
        at: "2026-07-03T12:00:00Z",
        reason: "manually_removed",
      };
      await webhook.handler(pullRequestAction("dequeued"));
      expect(calls.slice(2)).toMatchObject([
        { kind: "upsert", notice: { ask: "Ready to merge" } },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it.each([
    ["a push", { headCommittedAt: "2026-07-03T13:00:00Z" }],
    ["a force push", { forcePushedAt: "2026-07-03T13:00:00Z" }],
  ] as const)(
    "gives no merge ask after the merge queue's checks fail, until %s",
    async (_push, push) => {
      const fixture = await createGitHubFixture();
      const calls: InboxItemCall[] = [];
      const requests: string[] = [];
      const github: GitHubState = {
        draft: false,
        headCommittedAt: "2026-07-02T11:00:00Z",
        inMergeQueue: true,
        mergeableStates: ["clean"],
        merged: false,
        reviews: [
          {
            state: "APPROVED",
            submitted_at: "2026-07-02T12:00:00.000Z",
            user: { login: "Requester" },
          },
        ],
        state: "open",
      };
      mockGitHub(github, requests);
      try {
        await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
        const webhook = route(fixture, calls);
        await webhook.handler(pullRequestAction("enqueued"));

        github.inMergeQueue = false;
        github.mergeQueueRemoval = {
          at: "2026-07-03T12:00:00Z",
          reason: "failed_checks",
        };
        await webhook.handler(pullRequestAction("dequeued"));
        expect(calls).toEqual([]);

        Object.assign(github, push);
        await webhook.handler(checkSuiteCompleted());
        expect(calls).toMatchObject([
          { kind: "upsert", notice: { ask: "Ready to merge" } },
        ]);
      } finally {
        await fixture.close();
      }
    },
  );

  it("does not ask for the requester's review of a queued pull request", async () => {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    mockGitHub(
      {
        draft: false,
        inMergeQueue: true,
        mergeableStates: ["clean"],
        merged: false,
        reviews: [],
        state: "open",
      },
      requests,
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls).handler(checkSuiteCompleted());
      expect(requests).not.toContain("request Requester");
      expect(calls).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
