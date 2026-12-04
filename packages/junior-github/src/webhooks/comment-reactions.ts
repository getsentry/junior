/**
 * Each person's thumbs-up or thumbs-down on a Junior pull request comment or
 * review, sent as user feedback, like a dashboard Reply rating.
 *
 * GitHub sends no webhook for a reaction. The webhook for a Junior comment
 * marks its pull request, and the close of a marked pull request reads the
 * reactions once. Reactions added after the close are not counted.
 */
import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import {
  type GitHubCommentKind,
  type GitHubCommentRef,
  readGitHubCommentConversation,
} from "../comment-conversations.js";
import { issueInstallationToken } from "../credential-support.js";
import { PULL_REQUEST_COMMENT_REACTIONS } from "../graphql-documents.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import {
  type GitHubInstallationEnv,
  splitRepository,
} from "./installation-requests.js";
import { isBotLogin } from "./ownership.js";

// State reads of one close that run at once.
const STATE_CALLS = 5;

// Long enough for most pull requests to close.
const COMMENTED_TTL_MS = 90 * 24 * 60 * 60 * 1000;

// The dashboard's Reply rating for each reaction.
const RATINGS: Record<string, { label: string; rating: string }> = {
  THUMBS_DOWN: { label: "Bad reply", rating: "bad" },
  THUMBS_UP: { label: "Good reply", rating: "good" },
};

interface PullRequestTarget {
  number: number;
  repositoryFullName: string;
}

const repositorySchema = z.object({ full_name: z.string().min(1) });
const numberSchema = z.number().int().positive();
const authorSchema = z.object({ user: z.object({ login: z.string() }) });

// The webhooks for a new comment or review, with its author. A reply in a
// review thread sends only the review comment webhook.
const commentEventSchemas: Record<
  string,
  z.ZodType<PullRequestTarget & { login: string }>
> = {
  issue_comment: z
    .object({
      action: z.literal("created"),
      comment: authorSchema,
      issue: z.object({ number: numberSchema, pull_request: z.object({}) }),
      repository: repositorySchema,
    })
    .transform((event) => ({
      login: event.comment.user.login,
      number: event.issue.number,
      repositoryFullName: event.repository.full_name,
    })),
  pull_request_review: z
    .object({
      action: z.literal("submitted"),
      pull_request: z.object({ number: numberSchema }),
      repository: repositorySchema,
      review: authorSchema,
    })
    .transform((event) => ({
      login: event.review.user.login,
      number: event.pull_request.number,
      repositoryFullName: event.repository.full_name,
    })),
  pull_request_review_comment: z
    .object({
      action: z.literal("created"),
      comment: authorSchema,
      pull_request: z.object({ number: numberSchema }),
      repository: repositorySchema,
    })
    .transform((event) => ({
      login: event.comment.user.login,
      number: event.pull_request.number,
      repositoryFullName: event.repository.full_name,
    })),
};

const closedSchema = z.object({
  action: z.literal("closed"),
  pull_request: z.object({ merged: z.boolean(), number: numberSchema }),
  repository: repositorySchema,
});

// GitHub can return a null node for a deleted or hidden item.
function nodesSchema<T extends z.ZodType>(node: T) {
  return z
    .array(node.nullable())
    .transform((items) =>
      items.filter((item): item is NonNullable<typeof item> => item !== null),
    );
}

const commentSchema = z.object({
  author: z.object({ __typename: z.string(), login: z.string() }).nullable(),
  databaseId: z.number().int().nullable().optional(),
  reactionGroups: z
    .array(
      z.object({
        content: z.string(),
        reactors: z.object({
          nodes: nodesSchema(
            z.object({ __typename: z.string(), login: z.string().optional() }),
          ),
        }),
      }),
    )
    .nullable(),
  url: z.string(),
});
type Comment = z.output<typeof commentSchema>;

const reactionsSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        comments: z.object({ nodes: nodesSchema(commentSchema) }),
        reviews: z.object({
          nodes: nodesSchema(
            commentSchema.extend({
              comments: z.object({ nodes: nodesSchema(commentSchema) }),
            }),
          ),
        }),
      }),
    }),
  }),
});

function commentedKey(target: PullRequestTarget): string {
  return `pull-request-bot-commented:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

/** Parse the pull request of a new comment or review that Junior wrote. */
function botCommentTarget(args: {
  body: unknown;
  botEmail: string | undefined;
  eventName: string;
}): PullRequestTarget | undefined {
  const parsed = commentEventSchemas[args.eventName]?.safeParse(args.body);
  if (!parsed?.success) return undefined;
  const { login, ...target } = parsed.data;
  return isBotLogin(login, args.botEmail) ? target : undefined;
}

/** Read the comments and reviews of one pull request, with their reactions. */
async function loadCommentReactions(
  env: GitHubInstallationEnv,
  target: PullRequestTarget,
) {
  const { owner, name } = splitRepository(
    target.repositoryFullName,
    "pull request comment reactions",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: { pull_requests: "read" },
    repositories: [name],
  });
  return reactionsSchema.parse(
    await githubGraphqlRequest({
      body: {
        ...PULL_REQUEST_COMMENT_REACTIONS,
        variables: { name, number: target.number, owner },
      },
      token: token.token,
    }),
  ).data.repository.pullRequest;
}

/**
 * Mark a pull request when Junior comments on it. When a marked pull request
 * closes, send each person's thumbs-up or thumbs-down on a Junior comment or
 * review as user feedback. Feedback is optional, so a failure only warns.
 */
export async function recordGitHubBotCommentReactions(args: {
  body: unknown;
  botEmail: string | undefined;
  deliveryId: string;
  env: GitHubInstallationEnv;
  eventName: string;
  log?: Pick<PluginLogger, "feedback" | "warn"> | undefined;
  state: PluginState;
}): Promise<void> {
  try {
    const commented = botCommentTarget(args);
    if (commented) {
      await args.state.set(commentedKey(commented), true, COMMENTED_TTL_MS);
      return;
    }
    if (args.eventName !== "pull_request") return;
    const closed = closedSchema.safeParse(args.body);
    if (!closed.success) return;
    const target = {
      number: closed.data.pull_request.number,
      repositoryFullName: closed.data.repository.full_name,
    };
    if (!(await args.state.get(commentedKey(target)))) return;
    // Drop the mark first, so a second close delivery sends nothing.
    await args.state.delete(commentedKey(target));
    const pullRequest = await loadCommentReactions(args.env, target);
    // An inline comment without a saved Conversation is part of a review
    // that has one, so it falls back to its review's.
    const ref = (comment: Comment, kind: GitHubCommentKind) =>
      comment.databaseId ? [{ id: comment.databaseId, kind }] : [];
    const comments: {
      comment: Comment;
      kind: GitHubCommentKind;
      refs: GitHubCommentRef[];
    }[] = [
      ...pullRequest.comments.nodes.map((comment) => ({
        comment,
        kind: "conversation" as const,
        refs: ref(comment, "conversation"),
      })),
      ...pullRequest.reviews.nodes.flatMap((review) => [
        {
          comment: review,
          kind: "review_body" as const,
          refs: ref(review, "review_body"),
        },
        ...review.comments.nodes.map((comment) => ({
          comment,
          kind: "review" as const,
          refs: [...ref(comment, "review"), ...ref(review, "review_body")],
        })),
      ]),
    ];
    const rated = comments.flatMap((entry) => {
      const author = entry.comment.author;
      // GraphQL gives a bot's login without the `[bot]` that webhooks add.
      const login =
        author?.__typename === "Bot" ? `${author.login}[bot]` : author?.login;
      if (!isBotLogin(login, args.botEmail)) return [];
      const ratings = (entry.comment.reactionGroups ?? []).flatMap((group) => {
        const rating = RATINGS[group.content];
        // Only a person's reaction is feedback.
        return rating
          ? group.reactors.nodes.flatMap((reactor) =>
              reactor.__typename === "User" && reactor.login
                ? [{ ...rating, login: reactor.login }]
                : [],
            )
          : [];
      });
      return ratings.length > 0 ? [{ ...entry, ratings }] : [];
    });
    const conversationIds = await pLimit(STATE_CALLS).map(
      rated,
      async (entry) =>
        await readGitHubCommentConversation(args.state, entry.refs),
    );
    for (const [index, { comment, kind, ratings }] of rated.entries()) {
      const conversationId = conversationIds[index];
      for (const rating of ratings) {
        args.log?.feedback({
          message: rating.label,
          name: rating.login,
          source: "github_reaction",
          tags: {
            "app.github.comment.kind": kind,
            "app.reply.rating": rating.rating,
            ...(conversationId
              ? { "gen_ai.conversation.id": conversationId }
              : undefined),
            "vcs.change.id": String(target.number),
            "vcs.change.state": closed.data.pull_request.merged
              ? "merged"
              : "closed",
            "vcs.repository.name": target.repositoryFullName,
          },
          url: comment.url,
        });
      }
    }
  } catch (error) {
    args.log?.warn("GitHub comment reactions read failed", {
      deliveryId: args.deliveryId,
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
  }
}
