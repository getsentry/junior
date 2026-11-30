import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { describe, expect, it, vi } from "vitest";
import { createGitHubResolvePullRequestReviewThreadTool } from "../src/tools/resolve-pull-request-review-thread";
import { guardianContext } from "./plugin-harness";
const BOT_EMAIL = "123+junior[bot]@users.noreply.github.com";
const BOT_USER_ID = 123;

function response(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function toolContext(responses: Response[]) {
  const pending = [...responses];
  const fetch = vi.fn(async () => {
    const next = pending.shift();
    if (!next) throw new Error("unexpected GitHub request");
    return next;
  });
  const ctx = {
    egress: { fetch },
  };
  return {
    fetch,
    tool: bindPluginTool(
      createGitHubResolvePullRequestReviewThreadTool(BOT_EMAIL),
      ctx,
    ),
  };
}

function threadLookup(overrides?: {
  databaseId?: number;
  number?: number;
  repo?: string;
}) {
  return response({
    data: {
      node: {
        id: "PRRT_kwDOthread",
        isResolved: false,
        pullRequest: {
          author: { databaseId: overrides?.databaseId ?? BOT_USER_ID },
          number: overrides?.number ?? 1572,
          repository: { nameWithOwner: overrides?.repo ?? "getsentry/junior" },
        },
      },
    },
  });
}

describe("resolvePullRequestReviewThread", () => {
  it("is directly available to event turns", () => {
    expect(toolContext([]).tool.exposure).toBe("direct");
  });

  it("verifies Junior ownership by bot user id before resolving the thread", async () => {
    const { fetch, tool } = toolContext([
      threadLookup(),
      response({
        data: {
          resolveReviewThread: {
            thread: { id: "PRRT_kwDOthread", isResolved: true },
          },
        },
      }),
    ]);

    await expect(
      tool.execute?.(
        {
          repo: "getsentry/junior",
          thread_id: "PRRT_kwDOthread",
        },
        { toolCallId: "resolve-thread" },
      ),
    ).resolves.toEqual({
      target: "resolvePullRequestReviewThread",
      repo: "getsentry/junior",
      number: 1572,
      thread_id: "PRRT_kwDOthread",
      resolved: true,
    });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0]).toMatchObject({
      operation: "github.pull.review-thread.get",
      provider: "github",
    });
    const lookupRequest = fetch.mock.calls[0]?.[0]?.request as Request;
    await expect(lookupRequest.text()).resolves.toContain("databaseId");
    expect(fetch.mock.calls[1]?.[0]).toMatchObject({
      operation: "github.pull.review-thread.resolve:getsentry/junior",
      provider: "github",
    });
  });

  it.each([
    ["another bot id", { databaseId: 999 }],
    ["another repository", { repo: "getsentry/sentry" }],
  ])("denies %s before mutation", async (_name, overrides) => {
    const { fetch, tool } = toolContext([threadLookup(overrides)]);

    await expect(
      tool.execute?.(
        {
          repo: "getsentry/junior",
          thread_id: "PRRT_kwDOthread",
        },
        { toolCallId: "resolve-thread" },
      ),
    ).rejects.toMatchObject({
      name: "PluginToolInputError",
      message:
        "This bot can only resolve review threads on pull requests it authored. Leave this thread for a person to resolve.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports a missing review thread as a repairable tool error", async () => {
    const { fetch, tool } = toolContext([
      response({
        data: {
          node: null,
        },
      }),
    ]);

    await expect(
      tool.execute?.(
        {
          repo: "getsentry/junior",
          thread_id: "PRRT_missing",
        },
        { toolCallId: "missing-thread" },
      ),
    ).rejects.toMatchObject({
      name: "PluginToolInputError",
      message:
        "GitHub review thread was not found. Set thread_id to the node id of a review thread on a pull request in repo.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports a node that does not match a review thread as a repairable tool error instead of throwing", async () => {
    const { fetch, tool } = toolContext([
      // `node` resolved to a different GraphQL type, so none of the
      // `PullRequestReviewThread` inline-fragment fields came back.
      response({ data: { node: {} } }),
    ]);

    await expect(
      tool.execute?.(
        {
          repo: "getsentry/junior",
          thread_id: "PRRT_wrong_type",
        },
        { toolCallId: "wrong-type-thread" },
      ),
    ).rejects.toMatchObject({
      name: "PluginToolInputError",
      message:
        "GitHub review thread was not found. Set thread_id to the node id of a review thread on a pull request in repo.",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("tolerates unknown fields GitHub adds to the review thread response", async () => {
    const { fetch, tool } = toolContext([
      response({
        data: {
          node: {
            id: "PRRT_kwDOthread",
            isResolved: false,
            newGithubField: "unexpected-but-fine",
            pullRequest: {
              author: { databaseId: BOT_USER_ID, newField: true },
              number: 1572,
              repository: {
                nameWithOwner: "getsentry/junior",
                newField: true,
              },
              newField: true,
            },
          },
          extensions: { newTopLevelField: true },
        },
      }),
      response({
        data: {
          resolveReviewThread: {
            thread: {
              id: "PRRT_kwDOthread",
              isResolved: true,
              newField: true,
            },
            newField: true,
          },
        },
      }),
    ]);

    await expect(
      tool.execute?.(
        {
          repo: "getsentry/junior",
          thread_id: "PRRT_kwDOthread",
        },
        { toolCallId: "resolve-thread-extra-fields" },
      ),
    ).resolves.toEqual({
      target: "resolvePullRequestReviewThread",
      repo: "getsentry/junior",
      number: 1572,
      thread_id: "PRRT_kwDOthread",
      resolved: true,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("resolvePullRequestReviewThread call facts", () => {
  // GitHub names the thread's pull request; the repository read gives its
  // visibility.
  function context(own: boolean, threadRepo = "getsentry/junior") {
    return {
      ...guardianContext({ own }),
      egress: {
        async fetch({ request }: { request: Request }) {
          return request.url.endsWith("/graphql")
            ? Response.json({
                data: {
                  node: {
                    pullRequest: {
                      number: 691,
                      repository: { nameWithOwner: threadRepo },
                    },
                  },
                },
              })
            : Response.json({ private: true });
        },
      },
    } as never;
  }
  const input = { repo: "getsentry/junior", thread_id: "PRRT_1" } as never;

  it("allows resolving a thread on this work's pull request only", async () => {
    const tool = createGitHubResolvePullRequestReviewThreadTool(BOT_EMAIL);
    const target = { target: "getsentry/junior#691", audience: "internal" };
    await expect(tool.guardian?.(input, context(true))).resolves.toEqual({
      ...target,
      decision: "allow",
      reason: "own-pr-text",
    });
    await expect(tool.guardian?.(input, context(false))).resolves.toEqual(
      target,
    );
    // A thread in another repository names no pull request of this one.
    await expect(
      tool.guardian?.(input, context(true, "getsentry/other")),
    ).resolves.toEqual({ target: "getsentry/junior", audience: "internal" });
  });
});
