import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { juniorGitHubPullRequestRequesters } from "../src/db/schema";
import { recordJuniorPullRequest } from "./code-index";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import {
  commentRequest,
  mockConflictGitHub,
  type ConflictGitHub,
} from "./merge-conflict-pull-request";
import { mswServer } from "./msw";
import {
  createPluginHarness,
  signedRequest,
  type PluginHarness,
} from "./plugin-harness";

describe("merge conflict check after a push to the default branch", () => {
  let fixture: GitHubFixture;
  let h: PluginHarness;
  let github: ConflictGitHub;

  const deliver = async (
    deliveryId: string,
    request: Request = commentRequest(deliveryId),
  ) => {
    await h.deliver(request);
    await h.runStartedTasks();
  };
  const heartbeat = async (nowMs: number) => await h.heartbeat(nowMs);

  const conflicts = () =>
    h.published.filter(
      (event) => event.eventType === "pull_request.merge_conflict",
    );

  beforeEach(async () => {
    fixture = await createGitHubFixture();
    h = createPluginHarness(fixture);
    github = mockConflictGitHub();
  });

  afterEach(async () => {
    await fixture.close();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const pushedAt = Date.parse("2026-11-09T12:00:00.000Z");
  const minute = 60_000;
  let reads: number[][];
  let mergeability: Record<number, string>;
  let headSha: string;
  let approvals: Set<number>;
  let timeline: Array<{ __typename: string; [field: string]: unknown }>;
  const pushes = () =>
    timeline.filter((item) =>
      ["HeadRefForcePushedEvent", "PullRequestCommit"].includes(
        item.__typename,
      ),
    );
  const baseChanges = () =>
    timeline.filter((item) =>
      ["AutomaticBaseChangeSucceededEvent", "BaseRefChangedEvent"].includes(
        item.__typename,
      ),
    );
  const discussion = () =>
    timeline.filter(
      (item) => !pushes().includes(item) && !baseChanges().includes(item),
    );
  let historyReads: number;
  let historyPullRequests: number[];
  let duringRead: (() => Promise<void>) | undefined;

  function pushRequest(ref: string, repo = "getsentry/junior"): Request {
    return signedRequest({
      deliveryId: `push-${repo}-${ref}`,
      eventName: "push",
      body: {
        installation: { id: 456 },
        ref,
        repository: { default_branch: "main", full_name: repo },
      },
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers({ now: pushedAt, toFake: ["Date"] });
    reads = [];
    mergeability = { 946: "CONFLICTING", 947: "MERGEABLE" };
    headSha = "1111111111111111111111111111111111111111";
    approvals = new Set();
    timeline = [];
    historyReads = 0;
    historyPullRequests = [];
    duringRead = undefined;
    vi.stubEnv(
      "GITHUB_APP_BOT_EMAIL",
      "1234+sentry-junior[bot]@users.noreply.github.com",
    );
    mswServer.use(
      http.get(
        "https://api.github.com/repos/getsentry/junior/contents/.github/release.yml",
        () => HttpResponse.json({ message: "Not Found" }, { status: 404 }),
      ),
      http.post("https://api.github.com/graphql", async ({ request }) => {
        const { operationName, variables } = (await request.json()) as {
          operationName?: string;
          variables: Record<string, unknown> & { query?: string };
        };
        const history = (number: unknown) => ({
          createdAt: new Date(pushedAt - 60 * minute).toISOString(),
          reviewDecision: approvals.has(Number(number)) ? "APPROVED" : null,
          baseChanges: { nodes: baseChanges().slice(-10) },
          discussion: { nodes: discussion().slice(-50) },
          pushes: { nodes: pushes().slice(-100) },
        });
        if (variables["number"] !== undefined) {
          historyReads += 1;
          return HttpResponse.json({
            data: {
              repository: { pullRequest: history(variables["number"]) },
            },
          });
        }
        if (operationName === "PullRequestConflictHistory") {
          historyReads += 1;
          const data: Record<string, unknown> = {};
          for (let i = 0; variables[`number${i}`] !== undefined; i += 1) {
            historyPullRequests.push(Number(variables[`number${i}`]));
            data[`p${i}`] = { pullRequest: history(variables[`number${i}`]) };
          }
          return HttpResponse.json({ data });
        }
        const numbers: number[] = [];
        for (let i = 0; variables[`number${i}`] !== undefined; i += 1) {
          numbers.push(Number(variables[`number${i}`]));
        }
        reads.push(numbers);
        await duringRead?.();
        return HttpResponse.json({
          data: Object.fromEntries(
            numbers.map((number, i) => [
              `p${i}`,
              {
                pullRequest: {
                  baseRefName: "main",
                  headRefOid: headSha,
                  mergeable: mergeability[number],
                  number,
                  state: "OPEN",
                  url: `https://github.com/getsentry/junior/pull/${number}`,
                },
              },
            ]),
          ),
        });
      }),
    );
    const updatedAt = new Date(pushedAt - 60 * minute);
    await recordJuniorPullRequest(fixture, {
      number: 946,
      updatedAt,
    });
    await recordJuniorPullRequest(fixture, {
      number: 947,
      updatedAt,
    });
    await recordJuniorPullRequest(fixture, {
      finishedAt: updatedAt,
      number: 948,
      state: "merged",
      updatedAt,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the merge state that it reads into cache entries of the same head commit", async () => {
    const entry = (mergeable: boolean) => ({
      head: { sha: headSha },
      mergeable,
      state: "open",
    });
    h.watches.pullRequests.push("getsentry/junior#947");
    for (const [number, mergeable] of [
      [946, true],
      [947, false],
    ] as const) {
      await h.cache.update(`pulls:getsentry/junior#${number}`, () => ({
        ttlMs: 60 * minute,
        value: entry(mergeable),
      }));
    }
    await deliver("push-1", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 2 * minute);

    expect([
      await h.cache.get("pulls:getsentry/junior#946"),
      await h.cache.get("pulls:getsentry/junior#947"),
    ]).toEqual([entry(false), entry(true)]);
  });

  it("publishes a conflict with one read for a burst of pushes", async () => {
    await deliver("push-1", pushRequest("refs/heads/main"));
    vi.setSystemTime(pushedAt + minute);
    await deliver("push-2", pushRequest("refs/heads/main"));
    expect(reads).toHaveLength(0);

    await heartbeat(pushedAt + minute);
    expect(reads).toHaveLength(0);

    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toEqual([[946]]);
    expect(conflicts()).toEqual([
      expect.objectContaining({
        data: {
          baseBranch: "main",
          headSha: "1111111111111111111111111111111111111111",
          pullRequest: 946,
          repo: "getsentry/junior",
          stack: false,
          url: "https://github.com/getsentry/junior/pull/946",
        },
        identifier: "getsentry/junior#946",
      }),
      expect.objectContaining({ identifier: "getsentry/junior" }),
    ]);
    expect(github.pullRequestReads).toBe(0);
    expect(historyReads).toBe(1);

    await heartbeat(pushedAt + 10 * minute);
    expect(reads).toHaveLength(1);
  });

  it("reads only the pull requests that a watch wants, and the ones it saw conflict until that conflict goes", async () => {
    mergeability[947] = "CONFLICTING";
    await deliver("push-1", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toEqual([[946]]);

    h.watches.pullRequests.push("getsentry/junior#947");
    await deliver("push-2", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 4 * minute);
    expect(reads.at(-1)).toEqual([946, 947]);

    h.watches.pullRequests.pop();
    mergeability[947] = "UNKNOWN";
    await deliver("push-3", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 6 * minute);
    expect(reads.at(-1)).toEqual([946, 947]);
    await heartbeat(pushedAt + 7 * minute);
    expect(reads).toHaveLength(3);

    mergeability[947] = "MERGEABLE";
    await deliver("push-4", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 8 * minute);
    expect(reads.at(-1)).toEqual([946, 947]);
    await deliver("push-5", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 10 * minute);
    expect(reads.at(-1)).toEqual([946]);
  });

  it("reads the histories of a page's conflicts in one query, with one token", async () => {
    mergeability[947] = "CONFLICTING";
    h.watches.pullRequests.push("getsentry/junior#947");
    await deliver("push-1", pushRequest("refs/heads/main"));
    let tokenMints = 0;
    mswServer.use(
      http.post(
        "https://api.github.com/app/installations/456/access_tokens",
        () => {
          tokenMints += 1;
          return HttpResponse.json({
            expires_at: "2027-01-01T00:00:00.000Z",
            token: "installation-token",
          });
        },
      ),
    );
    await heartbeat(pushedAt + 2 * minute);

    expect(
      conflicts()
        .map((event) => event.identifier)
        .filter((identifier) => identifier.includes("#")),
    ).toEqual(["getsentry/junior#946", "getsentry/junior#947"]);
    expect(historyReads).toBe(1);
    expect(historyPullRequests).toEqual([946, 947]);
    expect(tokenMints).toBe(1);
  });

  it("checks the claimed repositories at the same time", async () => {
    await recordJuniorPullRequest(fixture, {
      number: 950,
      pullRequestId: "9500",
      repositoryFullName: "getsentry/sentry",
      repositoryId: "2",
      updatedAt: new Date(pushedAt - 60 * minute),
    });
    h.watches.pullRequests.push("getsentry/sentry#950");
    await deliver("push-1", pushRequest("refs/heads/main"));
    await deliver("push-2", pushRequest("refs/heads/main", "getsentry/sentry"));
    let inFlight = 0;
    let maxInFlight = 0;
    duringRead = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
    };
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toHaveLength(2);
    expect(maxInFlight).toBe(2);
  });

  it("reads again while GitHub calculates mergeability", async () => {
    mergeability[946] = "UNKNOWN";
    await deliver("push-1", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toHaveLength(1);
    expect(conflicts()).toEqual([]);

    mergeability[946] = "CONFLICTING";
    await heartbeat(pushedAt + 3 * minute);
    expect(reads).toHaveLength(2);
    expect(conflicts()).toHaveLength(2);
  });

  it("keeps a push that arrives during a check", async () => {
    await deliver("push-1", pushRequest("refs/heads/main"));
    vi.setSystemTime(pushedAt + 2 * minute);
    duringRead = async () => {
      duringRead = undefined;
      await deliver("push-2", pushRequest("refs/heads/main"));
    };
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toHaveLength(1);

    await heartbeat(pushedAt + 4 * minute);
    expect(reads).toHaveLength(2);
  });

  it("checks after a push that names the repository in another case", async () => {
    await deliver("push-1", pushRequest("refs/heads/main", "GetSentry/Junior"));
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toEqual([[946]]);
  });

  it("does not check after a push to another branch", async () => {
    await deliver("push-1", pushRequest("refs/heads/feat/other"));
    await heartbeat(pushedAt + 10 * minute);
    expect(reads).toHaveLength(0);
  });

  it("does not check a repository without open Junior pull requests", async () => {
    await deliver("push-1", pushRequest("refs/heads/main", "getsentry/other"));
    await heartbeat(pushedAt + 10 * minute);
    expect(reads).toHaveLength(0);
  });

  it("publishes no conflict that nothing wants", async () => {
    h.watches.conflicts = false;
    await deliver("push-1", pushRequest("refs/heads/main"));
    await heartbeat(pushedAt + 2 * minute);
    expect(reads).toHaveLength(0);
    expect(conflicts()).toEqual([]);
  });

  const hour = 60 * minute;
  const day = 24 * hour;

  const fixedShas = () => [
    ...new Set(
      conflicts()
        .filter((event) => event.identifier === "getsentry/junior#946")
        .map((event) => String(event.data?.["headSha"]).slice(0, 1)),
    ),
  ];

  async function checkAt(nowMs: number, sha: string): Promise<void> {
    vi.setSystemTime(nowMs);
    headSha = sha.repeat(40);
    await deliver(`push-${nowMs}`, pushRequest("refs/heads/main"));
    vi.setSystemTime(nowMs + 2 * minute);
    await heartbeat(nowMs + 2 * minute);
  }

  function reviewAt(nowMs: number, author: "Bot" | "User"): void {
    timeline.push({
      __typename: "PullRequestReview",
      author: { __typename: author },
      submittedAt: new Date(nowMs).toISOString(),
    });
  }

  async function askedInSlack(): Promise<void> {
    await fixture
      .db()
      .insert(juniorGitHubPullRequestRequesters)
      .values({
        conversationId: "slack:C1:1.0",
        createdAt: new Date(pushedAt),
        identityId: "identity-jane",
        number: 946,
        pullRequestId: "9460",
        repositoryFullName: "getsentry/junior",
        updatedAt: new Date(pushedAt),
      });
  }

  async function fixThatDoesNotLand(): Promise<void> {
    approvals.add(946);
    await checkAt(pushedAt, "1");
    await checkAt(pushedAt + day, "1");
  }

  const resume = {
    action: "resume",
    threadId: "slack:C1:1.0",
    itemId: "item-1",
    subject: { id: "9460", kind: "merge_conflict" },
    nowMs: pushedAt + day + hour,
  };

  it("closes the merge conflict item when the conflict is gone", async () => {
    await askedInSlack();
    await fixture
      .db()
      .insert(juniorGitHubPullRequestRequesters)
      .values({
        conversationId: "slack:C1:2.0",
        createdAt: new Date(pushedAt),
        identityId: "identity-jane",
        number: 947,
        pullRequestId: "9470",
        repositoryFullName: "getsentry/junior",
        updatedAt: new Date(pushedAt),
      });
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);

    mergeability[946] = "MERGEABLE";
    h.batches.length = 0;
    await checkAt(pushedAt + day + hour, "2");
    expect(
      h.batches.map((batch) =>
        batch.inboxItems?.map((entry) => entry.close.subject.id).sort(),
      ),
    ).toEqual([["9460"]]);
    await checkAt(pushedAt + day + 2 * hour, "2");
    expect(h.closedNotices).toEqual(["merge_conflict:9460"]);

    mergeability[946] = "CONFLICTING";
    await checkAt(pushedAt + day + 3 * hour, "1");
    expect(h.notices).toHaveLength(2);
  });

  it("asks no more after a Dismiss, also after the conflict goes and comes back", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    h.dismiss("merge_conflict:9460");

    mergeability[946] = "MERGEABLE";
    await checkAt(pushedAt + day + hour, "1");
    mergeability[946] = "CONFLICTING";
    await checkAt(pushedAt + day + 2 * hour, "1");
    expect(h.closedNotices).toEqual([]);
    expect(h.notices).toHaveLength(1);
  });

  it("fixes once a day while people work on the pull request", async () => {
    await askedInSlack();
    await checkAt(pushedAt, "1");
    await checkAt(pushedAt + 6 * hour, "2");
    expect(fixedShas()).toEqual(["1"]);

    reviewAt(pushedAt + 30 * hour, "User");
    await checkAt(pushedAt + 31 * hour, "3");
    await checkAt(pushedAt + 56 * hour, "4");
    expect(fixedShas()).toEqual(["1", "3", "4"]);
    expect(h.notices).toEqual([]);

    for (let i = 0; i < 120; i += 1) {
      timeline.push({
        __typename: "IssueComment",
        author: { __typename: "User" },
        createdAt: new Date(pushedAt + 57 * hour).toISOString(),
      });
    }
    await checkAt(pushedAt + 3 * day, "5");
    expect(fixedShas()).toEqual(["1", "3", "4"]);
    await checkAt(pushedAt + 3 * day + 9 * hour, "6");
    expect(fixedShas()).toEqual(["1", "3", "4", "6"]);
    expect(h.notices).toEqual([]);
  });

  it("fixes nothing and asks nobody when nobody worked on it for 2 days, until it is approved", async () => {
    await askedInSlack();
    reviewAt(pushedAt + day, "Bot");
    await checkAt(pushedAt + 2 * day, "1");
    await checkAt(pushedAt + 3 * day, "2");
    expect(fixedShas()).toEqual([]);

    approvals.add(946);
    await checkAt(pushedAt + 4 * day, "4");
    await checkAt(pushedAt + 4 * day + 30 * minute, "4");
    await checkAt(pushedAt + 4 * day + hour, "5");
    await checkAt(pushedAt + 4 * day + 2 * hour, "6");
    await checkAt(pushedAt + 4 * day + 3 * hour, "7");
    expect(fixedShas()).toEqual(["4", "5", "6"]);
    expect(h.notices).toEqual([]);

    reviewAt(pushedAt + 4 * day + 4 * hour, "User");
    await checkAt(pushedAt + 4 * day + 5 * hour, "8");
    expect(fixedShas()).toEqual(["4", "5", "6", "8"]);
  });

  it("starts the count again when a person merges the pull request below it in a stack", async () => {
    await askedInSlack();
    approvals.add(946);
    await checkAt(pushedAt, "1");
    await checkAt(pushedAt + hour, "2");
    await checkAt(pushedAt + 2 * hour, "3");
    expect(fixedShas()).toEqual(["1", "2", "3"]);

    timeline.push({
      __typename: "BaseRefChangedEvent",
      actor: { __typename: "Bot" },
      createdAt: new Date(pushedAt + 3 * hour).toISOString(),
    });
    await checkAt(pushedAt + 3 * hour + minute, "4");
    expect(fixedShas()).toEqual(["1", "2", "3"]);

    timeline.push({
      __typename: "AutomaticBaseChangeSucceededEvent",
      actor: { __typename: "User" },
      createdAt: new Date(pushedAt + 4 * hour).toISOString(),
    });
    await checkAt(pushedAt + 4 * hour, "4");
    expect(fixedShas()).toEqual(["1", "2", "3", "4"]);
    expect(h.notices).toEqual([]);
  });

  it("counts only the fixes it started, not merges and force pushes for requested work", async () => {
    await askedInSlack();
    for (let i = 1; i <= 3; i += 1) {
      timeline.push(
        {
          __typename: "PullRequestCommit",
          commit: {
            author: { user: { login: "sentry-junior[bot]" } },
            committedDate: new Date(pushedAt + i * hour).toISOString(),
          },
        },
        {
          __typename: "HeadRefForcePushedEvent",
          actor: { __typename: "Bot" },
          createdAt: new Date(pushedAt + i * hour + minute).toISOString(),
        },
      );
    }
    await checkAt(pushedAt + 4 * hour, "1");
    expect(fixedShas()).toEqual(["1"]);
    expect(h.notices).toEqual([]);
  });

  it("fixes a head commit once, and asks once to resume when that fix lands nothing in a day", async () => {
    await askedInSlack();
    approvals.add(946);
    await checkAt(pushedAt, "1");
    await checkAt(pushedAt + hour, "1");
    expect(fixedShas()).toEqual(["1"]);
    expect(h.notices).toEqual([]);
    h.failures.upsert = 1;
    await checkAt(pushedAt + day, "1");
    expect(h.notices).toEqual([]);
    await checkAt(pushedAt + day + hour, "1");
    expect(h.notices).toEqual([
      {
        conversationId: "slack:C1:1.0",
        notice: {
          askedIdentityIds: ["identity-jane"],
          assigneeIdentityIds: ["identity-jane"],
          body: "#946 conflicts with `main`, and the last fix did not land. Keep fixing tries again. Dismiss stops these asks for this pull request.",
          subject: {
            id: "9460",
            kind: "merge_conflict",
          },
          ask: "Merge conflict",
        },
      },
    ]);

    h.dismiss("merge_conflict:9460");
    reviewAt(pushedAt + 2 * day, "User");
    await checkAt(pushedAt + 2 * day + hour, "1");
    expect(h.notices).toHaveLength(1);
    expect(fixedShas()).toEqual(["1"]);
  });

  it("publishes a fix again when its publish failed", async () => {
    await askedInSlack();
    h.failures.publish = 1;
    await checkAt(pushedAt, "1").catch(() => undefined);
    expect(fixedShas()).toEqual([]);
    await checkAt(pushedAt + 10 * minute, "1");
    expect(fixedShas()).toEqual(["1"]);
  });

  it("asks again at once when the fix that Resume publishes fails", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    github.pullRequest.head.sha = "1".repeat(40);
    h.failures.publish = 1;
    await expect(h.act(resume)).rejects.toThrow("The event queue is down");
    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(h.notices).toHaveLength(2);
  });

  it("Resume starts a fix and the count again", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);

    github.pullRequest.head.sha = "1".repeat(40);
    h.watches.ownConflicts = false;
    const publishedBefore = h.published.length;
    await h.act(resume);
    expect(h.subscribed).toEqual([
      {
        events: expect.arrayContaining(["pull_request.merge_conflict"]),
        identifier: "getsentry/junior#946",
        publishedBefore,
      },
    ]);
    const resumed = conflicts().filter((event) =>
      event.eventKey.endsWith(":resume:item-1"),
    );
    expect(resumed).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ headSha: "1".repeat(40) }),
        identifier: "getsentry/junior#946",
      }),
      expect.objectContaining({ identifier: "getsentry/junior" }),
    ]);
    const published = conflicts().length;
    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(conflicts()).toHaveLength(published);

    await checkAt(pushedAt + day + 2 * hour, "5");
    await checkAt(pushedAt + day + 3 * hour, "6");
    await checkAt(pushedAt + day + 4 * hour, "7");
    expect(fixedShas()).toEqual(["1", "5", "6"]);
    expect(h.notices).toHaveLength(1);
  });

  it("Resume reads the current repository name from the code index", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    await fixture
      .db()
      .update(juniorGitHubPullRequestRequesters)
      .set({ repositoryFullName: "getsentry/junior-old" });
    github.pullRequest.head.sha = "1".repeat(40);
    await h.act(resume);
    expect(
      conflicts().filter((event) => event.eventKey.endsWith(":resume:item-1")),
    ).toEqual([
      expect.objectContaining({ identifier: "getsentry/junior#946" }),
      expect.objectContaining({ identifier: "getsentry/junior" }),
    ]);
    const published = conflicts().length;
    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(conflicts()).toHaveLength(published);
  });

  it("adds no fix for a conflict check during Resume after a repository rename", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    await fixture
      .db()
      .update(juniorGitHubPullRequestRequesters)
      .set({ repositoryFullName: "getsentry/junior-old" });
    github.pullRequest.head.sha = "1".repeat(40);
    const published = conflicts().length;
    vi.setSystemTime(resume.nowMs);
    github.duringPullRequestRead = () => checkAt(resume.nowMs, "2");
    await h.act(resume);
    expect(github.duringPullRequestRead).toBeUndefined();
    expect(
      conflicts()
        .slice(published)
        .every((event) => event.eventKey.endsWith(":resume:item-1")),
    ).toBe(true);
  });

  it("lets the next conflict ask again when Resume finds no pull request", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    const published = conflicts().length;
    await h.act({ ...resume, threadId: "slack:C9:9.0" });
    expect(conflicts()).toHaveLength(published);
    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(h.notices).toHaveLength(2);
  });

  it("adds no item for a conflict check that runs while Resume reads the pull request", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    github.pullRequest.head.sha = "1".repeat(40);
    vi.setSystemTime(resume.nowMs);
    github.duringPullRequestRead = () => checkAt(resume.nowMs, "1");
    await h.act(resume);
    expect(github.duringPullRequestRead).toBeUndefined();
    expect(h.notices).toHaveLength(1);
  });

  it("saves no Resume that starts no fix, so the next conflict asks again", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    github.pullRequest.mergeable = true;
    const published = conflicts().length;
    await h.act(resume);
    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(conflicts()).toHaveLength(published);
    expect(h.notices).toHaveLength(2);
  });

  it("asks again once when the fix that Resume started lands nothing in a day", async () => {
    await askedInSlack();
    await fixThatDoesNotLand();
    expect(h.notices).toHaveLength(1);
    github.pullRequest.head.sha = "1".repeat(40);
    await h.act(resume);
    expect(h.subscribed).toEqual([]);

    await checkAt(pushedAt + day + hour + 10 * minute, "1");
    expect(h.notices).toHaveLength(1);
    await checkAt(pushedAt + 2 * day + hour, "1");
    await checkAt(pushedAt + 2 * day + 2 * hour, "1");
    expect(h.notices).toHaveLength(2);
    await h.act({
      ...resume,
      itemId: "item-2",
      nowMs: pushedAt + 2 * day + 3 * hour,
    });
    expect(
      conflicts().filter((event) => event.eventKey.endsWith(":resume:item-2")),
    ).not.toEqual([]);
  });
});
