import type { PluginEgress } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  PULL_REQUEST_REVIEW_THREADS,
  RESOLVE_REVIEW_THREAD,
} from "./graphql-documents.js";
import { githubApi, githubErrorMessage } from "./tool-support/github-api.js";

const reviewThreadsSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          pageInfo: z.object({
            endCursor: z.string().nullable(),
            hasNextPage: z.boolean(),
          }),
          nodes: z.array(
            z.object({
              id: z.string(),
              isResolved: z.boolean(),
              comments: z.object({
                nodes: z.array(
                  z.object({ databaseId: z.number().nullable().optional() }),
                ),
              }),
            }),
          ),
        }),
      }),
    }),
  }),
});

/**
 * Return the review thread of a pull request whose first comment is
 * `rootCommentId`, or `undefined` when GitHub shows no such thread.
 */
export async function findReviewThread(
  egress: PluginEgress,
  input: { name: string; number: number; owner: string; rootCommentId: number },
): Promise<{ id: string; isResolved: boolean } | undefined> {
  let after: string | null = null;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the cursor from the page before.
    const response = await githubApi(egress, {
      operation: "github.pull.review-thread.list",
      method: "POST",
      path: "/graphql",
      body: {
        ...PULL_REQUEST_REVIEW_THREADS,
        variables: {
          owner: input.owner,
          name: input.name,
          number: input.number,
          after,
        },
      },
    });
    if (!response.ok) {
      throw new Error(
        `GitHub review thread list failed with HTTP ${response.status}: ${githubErrorMessage(response.body)}`,
      );
    }
    const threads = reviewThreadsSchema.parse(response.body).data.repository
      .pullRequest.reviewThreads;
    const thread = threads.nodes.find(
      (node) => node.comments.nodes[0]?.databaseId === input.rootCommentId,
    );
    if (thread) return { id: thread.id, isResolved: thread.isResolved };
    if (!threads.pageInfo.hasNextPage || !threads.pageInfo.endCursor) {
      return undefined;
    }
    after = threads.pageInfo.endCursor;
  }
}

const resolveResultSchema = z
  .object({
    data: z
      .object({
        resolveReviewThread: z
          .object({
            thread: z
              .object({ id: z.string(), isResolved: z.boolean() })
              .passthrough(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

/**
 * Resolve one review thread in `repo`, and throw unless GitHub resolved it.
 * The caller proves that the bot authored the thread's pull request.
 */
export async function resolveReviewThread(
  egress: PluginEgress,
  repo: string,
  threadId: string,
): Promise<void> {
  const response = await githubApi(egress, {
    operation: `github.pull.review-thread.resolve:${repo.toLowerCase()}`,
    method: "POST",
    path: "/graphql",
    body: { ...RESOLVE_REVIEW_THREAD, variables: { threadId } },
  });
  if (!response.ok) {
    throw new Error(
      `GitHub review thread resolution failed with HTTP ${response.status}: ${githubErrorMessage(response.body)}`,
    );
  }
  const result = resolveResultSchema.safeParse(response.body);
  if (!result.success) {
    // The mutation was sent, so it may have succeeded despite the
    // unexpected response shape.
    throw new Error(
      "GitHub review thread resolution returned an unexpected response shape.",
      { cause: result.error },
    );
  }
  const resolved = result.data.data.resolveReviewThread.thread;
  if (resolved.id !== threadId || !resolved.isResolved) {
    throw new Error("GitHub did not resolve the requested review thread.");
  }
}
