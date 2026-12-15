import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitHubFixture } from "./github-db";
import {
  SUBJECT,
  PULL_URL,
  mockGitHub,
  route,
  seedJuniorPullRequest,
  stubGitHubAppEnv,
  type GitHubState,
  type InboxItemCall,
} from "./pull-request-action-harness";
import { pullRequestAction, reviewSubmitted } from "./pull-request-webhooks";

describe("requester review of a draft", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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
});
