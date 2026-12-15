import {
  type PluginEgress,
  definePluginTool,
  PluginToolInputError,
  pluginToolOutputSchema,
  type PluginToolOutput,
} from "@sentry/junior-plugin-api";
import {
  pullRequestCall,
  repositoryCall,
} from "../tool-support/guardian-call.js";
import * as z from "zod";
import { REVIEW_THREAD_OWNERSHIP } from "../graphql-documents.js";
import { resolveReviewThread } from "../pull-request-review-threads.js";
import { botUserIdFromEmail } from "../webhooks/ownership.js";
import {
  githubApi,
  githubErrorMessage,
  parseRepo,
} from "../tool-support/github-api.js";

const inputSchema = z
  .object({
    repo: z
      .string()
      .describe(
        'Repository in "owner/name" format. Required because GraphQL has no repo path.',
      ),
    thread_id: z
      .string()
      .trim()
      .min(1)
      .describe(
        "GitHub pull request review thread node ID (the `threadId` / `id` variable used by `gh api graphql` resolveReviewThread).",
      ),
  })
  .strict();

const threadPullRequestSchema = z.object({
  data: z.object({
    node: z.object({
      pullRequest: z.object({
        number: z.number(),
        repository: z.object({ nameWithOwner: z.string() }),
      }),
    }),
  }),
});

async function threadPullRequest(
  egress: PluginEgress,
  repo: string,
  threadId: string,
): Promise<number | undefined> {
  try {
    const response = await githubApi(egress, {
      operation: "github.pull.review-thread.get",
      method: "POST",
      path: "/graphql",
      body: { ...REVIEW_THREAD_OWNERSHIP, variables: { threadId } },
    });
    const parsed = threadPullRequestSchema.safeParse(response.body);
    if (!response.ok || !parsed.success) return undefined;
    const pullRequest = parsed.data.data.node.pullRequest;
    return pullRequest.repository.nameWithOwner.toLowerCase() ===
      repo.toLowerCase()
      ? pullRequest.number
      : undefined;
  } catch {
    return undefined;
  }
}

const outputSchema = pluginToolOutputSchema.extend({
  target: z.literal("resolvePullRequestReviewThread"),
  repo: z.string(),
  number: z.number(),
  thread_id: z.string(),
  resolved: z.boolean(),
  url: z.string().optional(),
});
interface Result extends PluginToolOutput {
  target: "resolvePullRequestReviewThread";
  repo: string;
  number: number;
  thread_id: string;
  resolved: boolean;
  url?: string;
}

export function createGitHubResolvePullRequestReviewThreadTool(
  botEmail: string | undefined,
) {
  return definePluginTool({
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Resolve a GitHub pull request review thread. github_updatePullRequestFeedback already resolves the thread of an inline review comment that it marks addressed, so use this tool only for another thread. Only works on pull requests the bot authored.",
    exposure: "direct",
    guardian: async (input, ctx) => {
      const pullRequest = await threadPullRequest(
        ctx.egress,
        input.repo,
        input.thread_id,
      );
      return pullRequest === undefined
        ? await repositoryCall(input.repo, ctx)
        : await pullRequestCall({ ...input, pull_request: pullRequest }, ctx, [
            "thread_id",
          ]);
    },
    inputSchema,
    outputSchema,
    async execute(
      input,
      _options,
      ctx: { egress: PluginEgress },
    ): Promise<Result> {
      const parsedInput = inputSchema.safeParse(input);
      if (!parsedInput.success) {
        throw new PluginToolInputError(
          "Invalid GitHub resolvePullRequestReviewThread input. Check the arguments against the tool schema and call it again.",
          { cause: parsedInput.error },
        );
      }
      const repo = parseRepo(parsedInput.data.repo);
      const botUserId = botUserIdFromEmail(botEmail);
      if (botUserId === undefined) {
        throw new Error("GitHub App bot identity is not configured.");
      }

      const lookupResponse = await githubApi(ctx.egress, {
        operation: "github.pull.review-thread.get",
        method: "POST",
        path: "/graphql",
        body: {
          ...REVIEW_THREAD_OWNERSHIP,
          variables: { threadId: parsedInput.data.thread_id },
        },
      });
      const lookupPayload = lookupResponse.body;
      if (!lookupResponse.ok) {
        throw new Error(
          `GitHub review thread lookup failed with HTTP ${lookupResponse.status}: ${githubErrorMessage(lookupPayload)}`,
        );
      }
      const threadNodeSchema = z
        .object({
          id: z.string(),
          isResolved: z.boolean(),
          comments: z
            .object({ nodes: z.array(z.object({ url: z.string() })) })
            .optional(),
          pullRequest: z
            .object({
              author: z
                .object({ databaseId: z.number().optional() })
                .passthrough()
                .nullable(),
              number: z.number(),
              repository: z.object({ nameWithOwner: z.string() }).passthrough(),
              url: z.string().optional(),
            })
            .passthrough(),
        })
        .passthrough();
      const lookupResultSchema = z
        .object({
          data: z
            .object({
              node: z.unknown().nullable().optional(),
            })
            .passthrough(),
        })
        .passthrough();
      const lookupResult = lookupResultSchema.safeParse(lookupPayload);
      const rawNode = lookupResult.success
        ? lookupResult.data.data.node
        : undefined;
      const parsedNode =
        rawNode == null ? undefined : threadNodeSchema.safeParse(rawNode);
      if (!parsedNode?.success) {
        throw new PluginToolInputError(
          "GitHub review thread was not found. Set thread_id to the node id of a review thread on a pull request in repo.",
        );
      }
      const thread = parsedNode.data;
      const threadUrl =
        thread.comments?.nodes[0]?.url ?? thread.pullRequest.url;

      const pullRequest = thread.pullRequest;
      const ownsPullRequest =
        pullRequest.repository.nameWithOwner.toLowerCase() ===
          repo.ref.toLowerCase() &&
        pullRequest.author?.databaseId === botUserId;
      if (!ownsPullRequest) {
        throw new PluginToolInputError(
          "This bot can only resolve review threads on pull requests it authored. Leave this thread for a person to resolve.",
        );
      }
      if (thread.isResolved) {
        return {
          target: "resolvePullRequestReviewThread",
          repo: repo.ref,
          number: pullRequest.number,
          thread_id: thread.id,
          resolved: true,
          ...(threadUrl ? { url: threadUrl } : undefined),
        };
      }

      await resolveReviewThread(ctx.egress, repo.ref, thread.id);
      return {
        target: "resolvePullRequestReviewThread",
        repo: repo.ref,
        number: pullRequest.number,
        thread_id: thread.id,
        resolved: true,
        ...(threadUrl ? { url: threadUrl } : undefined),
      };
    },
  });
}
