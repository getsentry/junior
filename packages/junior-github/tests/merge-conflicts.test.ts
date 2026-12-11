import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import {
  commentRequest,
  mockConflictGitHub,
  pullRequestRequest,
  pullRequestResponse,
  type ConflictGitHub,
} from "./merge-conflict-pull-request";
import { createPluginHarness, type PluginHarness } from "./plugin-harness";

describe("merge conflict check on webhook events", () => {
  let fixture: GitHubFixture;
  let h: PluginHarness;
  let github: ConflictGitHub;

  // A webhook starts the merge state patch, and the queue runs it.
  const deliver = async (
    deliveryId: string,
    request: Request = commentRequest(deliveryId),
  ) => {
    await h.deliver(request);
    await h.runStartedTasks();
  };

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

  it("publishes a conflict found when another event arrives for a watched pull request", async () => {
    await deliver("delivery-1");

    expect(h.published.map((event) => event.eventType)).toEqual([
      "pull_request.comment.created",
      "pull_request.comment.created",
      "pull_request.merge_conflict",
      "pull_request.merge_conflict",
    ]);
    expect(conflicts()).toEqual([
      expect.objectContaining({
        eventKey:
          "github:merge-conflict:getsentry/junior#946:1111111111111111111111111111111111111111",
        identifier: "getsentry/junior#946",
        objectType: "code_change",
        trustedSummary:
          "GitHub PR getsentry/junior#946 has merge conflicts with main.",
        data: {
          baseBranch: "main",
          headSha: "1111111111111111111111111111111111111111",
          pullRequest: 946,
          repo: "getsentry/junior",
          stack: false,
          url: "https://github.com/getsentry/junior/pull/946",
        },
      }),
      expect.objectContaining({ identifier: "getsentry/junior" }),
    ]);

    // The same head commit keeps its event key, so a Watch gets it once.
    // After Junior merges the base branch, a new conflict gets a new key.
    github.pullRequest = pullRequestResponse({
      headSha: "2222222222222222222222222222222222222222",
      mergeable: false,
      mergeableState: "dirty",
      updatedAt: "2026-07-02T13:00:00.000Z",
    });
    // The push names the new head before GitHub calculates its merge
    // state, and its patch reads the conflict.
    await deliver(
      "delivery-2",
      pullRequestRequest("delivery-2", "synchronize", {
        ...github.pullRequest,
        mergeable: null,
        mergeable_state: "unknown",
      }),
    );
    expect(conflicts().map((event) => event.eventKey)).toEqual([
      expect.stringContaining(":1111111111111111111111111111111111111111"),
      expect.stringContaining(":1111111111111111111111111111111111111111"),
      expect.stringContaining(":2222222222222222222222222222222222222222"),
      expect.stringContaining(":2222222222222222222222222222222222222222"),
    ]);
  });

  it("checks a burst of events on one pull request with one patch, not in the webhooks", async () => {
    // Both events fall in one 5 s window.
    vi.useFakeTimers({
      now: Date.parse("2026-07-02T12:00:01Z"),
      toFake: ["Date"],
    });
    await h.deliver(commentRequest("delivery-1"));
    await h.deliver(commentRequest("delivery-2"));
    expect(github.restReads).toBe(0);
    expect(github.pullRequestReads).toBe(0);
    expect(conflicts()).toEqual([]);
    const patches = h.startedTasks.filter(
      (task) => task.name === "patchPullRequest",
    );
    // The patch runs 5 s after its window ends.
    expect(patches).toEqual([
      {
        delaySeconds: 9,
        key: expect.stringMatching(/^pulls:getsentry\/junior#946::\d+$/),
        name: "patchPullRequest",
        payload: { key: "pulls:getsentry/junior#946" },
      },
      expect.objectContaining({ key: patches[0]?.key }),
    ]);

    // The queue keeps one task per key.
    h.startedTasks.splice(0, h.startedTasks.length, ...patches.slice(0, 1));
    await h.runStartedTasks();
    expect(github.pullRequestReads).toBe(1);
    expect(conflicts()).toHaveLength(2);
  });

  it("publishes no conflict while GitHub calculates mergeability", async () => {
    github.pullRequest = pullRequestResponse({
      headSha: "1111111111111111111111111111111111111111",
      mergeable: null,
      mergeableState: "unknown",
    });
    await deliver("delivery-1");
    expect(github.pullRequestReads).toBe(1);
    expect(conflicts()).toEqual([]);
  });

  it("does not read the pull request when nothing wants conflicts", async () => {
    h.watches.conflicts = false;
    await deliver("delivery-1");
    expect(github.pullRequestReads).toBe(0);
    expect(conflicts()).toEqual([]);
  });

  it("does not mark a comment when only conflicts are watched", async () => {
    h.watches.comments = false;
    await deliver("delivery-1");
    expect(github.reactions).toBe(0);
    expect(conflicts()).toHaveLength(2);
  });

  it("drops the conflict mark on a clean read that only conflict waiters start", async () => {
    const fixes = () =>
      h.published.filter(
        (event) => event.eventType === "pull_request.merge_conflict.resolved",
      );
    await deliver("delivery-1");
    expect(conflicts()).toHaveLength(2);

    // A change on the base branch fixed it, and nothing waits for the fix.
    github.pullRequest = pullRequestResponse({
      headSha: "1111111111111111111111111111111111111111",
      mergeable: true,
      mergeableState: "clean",
    });
    await deliver("delivery-2");
    const published = fixes().length;

    // A waiter that comes later does not get that earlier fix.
    h.watches.fixes = true;
    await deliver("delivery-3");
    expect(fixes()).toHaveLength(published);
  });

  it("uses the mergeability in a pull request webhook without reading the pull request", async () => {
    await deliver(
      "delivery-1",
      pullRequestRequest(
        "delivery-1",
        "ready_for_review",
        pullRequestResponse({
          headSha: "3333333333333333333333333333333333333333",
          mergeable: false,
          mergeableState: "dirty",
        }),
      ),
    );
    expect(github.pullRequestReads).toBe(0);
    expect(conflicts().map((event) => event.eventKey)).toEqual([
      expect.stringContaining(":3333333333333333333333333333333333333333"),
      expect.stringContaining(":3333333333333333333333333333333333333333"),
    ]);
  });
});
