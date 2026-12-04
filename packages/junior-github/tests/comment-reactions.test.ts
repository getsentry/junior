import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitHubFixture } from "./github-db";
import { mswServer } from "./msw";
import { createPluginHarness, signedRequest } from "./plugin-harness";
import { stubGitHubAppEnv } from "./pull-request-action-harness";

const repository = {
  full_name: "getsentry/sentry-javascript",
  id: 3001,
  name: "sentry-javascript",
  owner: { login: "getsentry" },
};
const installation = { id: 456 };
const junior = { login: "sentry-junior[bot]" };
const pullRequest = {
  body: null,
  closed_at: "2026-07-02T12:00:00Z",
  created_at: "2026-07-01T12:00:00Z",
  id: 5001,
  merged: true,
  merged_at: "2026-07-02T12:00:00Z",
  number: 27158,
  title: "Fix the span name",
  updated_at: "2026-07-02T12:00:00Z",
  user: { login: "Reviewer" },
};

const PULL_URL = "https://github.com/getsentry/sentry-javascript/pull/27158";

/** Reaction groups, with each reactor's login. A `[bot]` login is a bot. */
function reactions(groups: Record<string, string[]>) {
  return Object.entries(groups).map(([content, logins]) => ({
    content,
    reactors: {
      nodes: logins.map((login) =>
        login.endsWith("[bot]")
          ? { __typename: "Bot" }
          : { __typename: "User", login },
      ),
    },
  }));
}

/** Serve the reaction read, and count how often GitHub is asked for it. */
function serveReactions(): { reads: number } {
  const served = { reads: 0 };
  mswServer.use(
    http.post(
      "https://api.github.com/app/installations/456/access_tokens",
      () =>
        HttpResponse.json({
          expires_at: "2027-01-01T00:00:00.000Z",
          token: "installation-token",
        }),
    ),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      const body = (await request.json()) as { operationName: string };
      expect(body.operationName).toBe("PullRequestCommentReactions");
      served.reads += 1;
      return HttpResponse.json({
        data: {
          repository: {
            pullRequest: {
              comments: {
                nodes: [
                  {
                    author: { __typename: "Bot", login: "sentry-junior" },
                    reactionGroups: reactions({
                      HEART: ["carol"],
                      THUMBS_UP: ["alice", "bob", "dependabot[bot]"],
                    }),
                    url: `${PULL_URL}#issuecomment-1`,
                  },
                  // Reactions on a person's comment are not about Junior.
                  {
                    author: { __typename: "User", login: "Reviewer" },
                    reactionGroups: reactions({ THUMBS_UP: ["alice"] }),
                    url: `${PULL_URL}#issuecomment-2`,
                  },
                ],
              },
              reviews: {
                nodes: [
                  {
                    author: { __typename: "Bot", login: "sentry-junior" },
                    comments: {
                      nodes: [
                        {
                          author: { __typename: "Bot", login: "sentry-junior" },
                          reactionGroups: reactions({ THUMBS_DOWN: ["carol"] }),
                          url: `${PULL_URL}#discussion_r3`,
                        },
                      ],
                    },
                    reactionGroups: reactions({ THUMBS_UP: [] }),
                    url: `${PULL_URL}#pullrequestreview-4`,
                  },
                ],
              },
            },
          },
        },
      });
    }),
  );
  return served;
}

describe("reactions on Junior's pull request comments", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends each person's thumbs on Junior's comments as feedback once, when the pull request closes", async () => {
    const fixture = await createGitHubFixture();
    try {
      const harness = createPluginHarness(fixture);
      const served = serveReactions();
      const close = (deliveryId: string) =>
        harness.deliver(
          signedRequest({
            body: {
              action: "closed",
              installation,
              pull_request: pullRequest,
              repository,
              sender: { login: "Reviewer" },
            },
            deliveryId,
            eventName: "pull_request",
          }),
        );

      await harness.deliver(
        signedRequest({
          body: {
            action: "submitted",
            installation,
            pull_request: pullRequest,
            repository,
            review: {
              body: "Looks off.",
              id: 1,
              state: "commented",
              user: junior,
            },
            sender: junior,
          },
          deliveryId: "review-1",
          eventName: "pull_request_review",
        }),
      );
      await close("close-1");
      await close("close-2");

      expect(served.reads).toBe(1);
      const tags = {
        "vcs.change.id": "27158",
        "vcs.change.state": "merged",
        "vcs.repository.name": "getsentry/sentry-javascript",
      };
      const good = (name: string) => ({
        message: "Good reply",
        name,
        source: "github_reaction",
        tags: {
          ...tags,
          "app.github.comment.kind": "conversation",
          "app.reply.rating": "good",
        },
        url: `${PULL_URL}#issuecomment-1`,
      });
      expect(harness.feedback).toEqual([
        good("alice"),
        good("bob"),
        {
          message: "Bad reply",
          name: "carol",
          source: "github_reaction",
          tags: {
            ...tags,
            "app.github.comment.kind": "review",
            "app.reply.rating": "bad",
          },
          url: `${PULL_URL}#discussion_r3`,
        },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it("reads the reactions when Junior only replied in a review thread", async () => {
    const fixture = await createGitHubFixture();
    try {
      const harness = createPluginHarness(fixture);
      const served = serveReactions();
      await harness.deliver(
        signedRequest({
          body: {
            action: "created",
            comment: { body: "Fixed.", id: 3, user: junior },
            installation,
            pull_request: pullRequest,
            repository,
            sender: junior,
          },
          deliveryId: "reply-1",
          eventName: "pull_request_review_comment",
        }),
      );
      await harness.deliver(
        signedRequest({
          body: {
            action: "closed",
            installation,
            pull_request: pullRequest,
            repository,
            sender: { login: "Reviewer" },
          },
          deliveryId: "close-1",
          eventName: "pull_request",
        }),
      );

      expect(served.reads).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("reads nothing when Junior did not comment on the pull request", async () => {
    const fixture = await createGitHubFixture();
    try {
      const harness = createPluginHarness(fixture);
      const served = serveReactions();
      await harness.deliver(
        signedRequest({
          body: {
            action: "closed",
            installation,
            pull_request: pullRequest,
            repository,
            sender: { login: "Reviewer" },
          },
          deliveryId: "close-1",
          eventName: "pull_request",
        }),
      );

      expect(served.reads).toBe(0);
      expect(harness.feedback).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
