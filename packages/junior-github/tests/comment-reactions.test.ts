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

function reactions(groups: Record<string, string[]>) {
  return Object.entries(groups).map(([content, reactors]) => ({
    content,
    reactors: {
      nodes: reactors.map((__typename) => ({ __typename })),
      totalCount: reactors.length,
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
                      HEART: ["User"],
                      THUMBS_UP: ["User", "User", "Bot"],
                    }),
                  },
                  // A person's comment does not count.
                  {
                    author: { __typename: "User", login: "Reviewer" },
                    reactionGroups: reactions({ THUMBS_UP: ["User"] }),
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
                          reactionGroups: reactions({ THUMBS_DOWN: ["User"] }),
                        },
                      ],
                    },
                    reactionGroups: reactions({ THUMBS_UP: [] }),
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

  it("counts people's thumbs on Junior's comments once, when the pull request closes", async () => {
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
      const change = {
        "vcs.change.id": "27158",
        "vcs.change.state": "merged",
        "vcs.repository.name": "getsentry/sentry-javascript",
      };
      expect(harness.metrics).toEqual([
        {
          attributes: {
            ...change,
            "app.github.comment.kind": "conversation",
            "app.github.reaction.content": "thumbs_up",
          },
          name: "github.bot_comment.reaction",
          value: 2,
        },
        {
          attributes: {
            ...change,
            "app.github.comment.kind": "review",
            "app.github.reaction.content": "thumbs_down",
          },
          name: "github.bot_comment.reaction",
          value: 1,
        },
      ]);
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
      expect(harness.metrics).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
