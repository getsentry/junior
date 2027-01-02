import type { PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  PULL_REQUEST_REQUIRED_CHECKS,
  PULL_REQUEST_REVIEW_AGAIN,
} from "./graphql-documents.js";

export type GitHubRead = (request: {
  body: unknown;
  operation: string;
  path: string;
}) => Promise<unknown>;

export type ReviewAgainReadiness = "checks" | "none" | "ready";

const reactorsSchema = z.object({
  reactionGroups: z.array(
    z.object({
      content: z.string(),
      reactors: z.object({
        nodes: z.array(
          z.object({ databaseId: z.number().optional() }).nullable(),
        ),
      }),
    }),
  ),
});

const checkContextSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    conclusion: z.string().nullable(),
    name: z.string(),
    status: z.string(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    context: z.string(),
    state: z.string(),
  }),
]);

export const requiredChecksSchema = z.object({
  baseRef: z
    .object({
      refUpdateRule: z
        .object({
          requiredStatusCheckContexts: z
            .array(z.string().nullable())
            .nullable(),
        })
        .nullable(),
      rules: z.object({
        nodes: z.array(
          z
            .object({
              parameters: z
                .object({
                  requiredStatusChecks: z
                    .array(z.object({ context: z.string() }))
                    .optional(),
                })
                .nullable(),
            })
            .nullable(),
        ),
      }),
    })
    .nullable(),
  baseRefName: z.string().min(1),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              contexts: z.object({
                nodes: z.array(checkContextSchema.nullable()),
                pageInfo: z.object({ hasNextPage: z.boolean() }),
              }),
            })
            .nullable(),
        }),
      }),
    ),
  }),
});

const requiredChecksReadSchema = z.object({
  data: z.object({
    repository: z.object({ pullRequest: requiredChecksSchema }),
  }),
});

const feedbackReviewSchema = reactorsSchema.extend({
  body: z.string(),
  comments: z.object({
    nodes: z.array(
      reactorsSchema.extend({ databaseId: z.number().nullable() }).nullable(),
    ),
    totalCount: z.number(),
  }),
  databaseId: z.number().nullable(),
  state: z.string(),
  submittedAt: z.string().nullable(),
});

const timelineLoginSchema = z
  .object({ login: z.string().optional() })
  .nullable();

const reviewAgainSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: requiredChecksSchema.extend({
        reviewRequests: z.object({
          nodes: z.array(
            z
              .object({
                requestedReviewer: z
                  .object({
                    __typename: z.string(),
                    login: z.string().optional(),
                  })
                  .nullable(),
              })
              .nullable(),
          ),
        }),
        decision: z.object({ nodes: z.array(feedbackReviewSchema.nullable()) }),
        reviews: z.object({ nodes: z.array(feedbackReviewSchema.nullable()) }),
        timelineItems: z.object({
          nodes: z.array(
            z
              .discriminatedUnion("__typename", [
                z.object({
                  __typename: z.literal("ReviewRequestedEvent"),
                  createdAt: z.string(),
                  requestedReviewer: timelineLoginSchema,
                }),
                z.object({
                  __typename: z.literal("ReviewRequestRemovedEvent"),
                  actor: timelineLoginSchema,
                  createdAt: z.string(),
                  requestedReviewer: timelineLoginSchema,
                }),
              ])
              .nullable(),
          ),
        }),
      }),
    }),
  }),
});

const MARKED_CONTENTS = new Set(["THUMBS_DOWN", "THUMBS_UP"]);

const PASSING_CONCLUSIONS = new Set(["NEUTRAL", "SKIPPED", "SUCCESS"]);

type CheckContext = z.output<typeof checkContextSchema>;

export function checkContextState(
  context: CheckContext,
): "failing" | "passing" | "pending" {
  if (context.__typename === "CheckRun") {
    if (context.status !== "COMPLETED") return "pending";
    return PASSING_CONCLUSIONS.has(context.conclusion ?? "")
      ? "passing"
      : "failing";
  }
  if (context.state === "SUCCESS") return "passing";
  return context.state === "PENDING" || context.state === "EXPECTED"
    ? "pending"
    : "failing";
}

function markedBy(
  reactable: z.output<typeof reactorsSchema>,
  botUserId: number,
): boolean {
  return reactable.reactionGroups.some(
    (group) =>
      MARKED_CONTENTS.has(group.content) &&
      group.reactors.nodes.some((reactor) => reactor?.databaseId === botUserId),
  );
}

function requiredChecksPass(
  required: Set<string>,
  contexts: CheckContext[],
  incomplete: boolean,
): boolean {
  for (const name of required) {
    const states = contexts
      .filter(
        (context) =>
          (context.__typename === "CheckRun"
            ? context.name
            : context.context) === name,
      )
      .map(checkContextState);
    if (states.length === 0 && incomplete) return false;
    if (states.length === 0 || states.some((state) => state !== "passing")) {
      return false;
    }
  }
  return true;
}

type FeedbackReview = z.output<typeof feedbackReviewSchema>;

async function feedbackReviews(
  decided: FeedbackReview | undefined,
  comments: FeedbackReview[],
  askedAt: number,
  commentsCount: () => Promise<boolean>,
): Promise<FeedbackReview[] | undefined> {
  const decidedAt =
    decided?.state === "APPROVED" || decided?.state === "DISMISSED"
      ? Date.parse(decided.submittedAt ?? "")
      : undefined;
  const since = Date.parse(decided?.submittedAt ?? "");
  const feedback = comments.filter((review) => {
    const at = Date.parse(review.submittedAt ?? "");
    if (decided && !(at > since)) return false;
    return decidedAt === undefined || (askedAt > decidedAt && at > askedAt);
  });
  const changeRequest = decided?.state === "CHANGES_REQUESTED";
  if (feedback.length > 0 && (await commentsCount())) {
    return changeRequest ? [decided, ...feedback] : feedback;
  }
  return changeRequest ? [decided] : undefined;
}

export async function readReviewAgainReadiness(
  read: GitHubRead,
  target: {
    botUserId: number;
    isRequester?: (() => Promise<boolean>) | undefined;
    marked?: { id: number; kind: "review" | "review_body" } | undefined;
    name: string;
    number: number;
    owner: string;
    reviewer: string;
  },
): Promise<ReviewAgainReadiness> {
  const { name, number, owner, reviewer } = target;
  const pull = reviewAgainSchema.parse(
    await read({
      body: {
        ...PULL_REQUEST_REVIEW_AGAIN,
        variables: { name, number, owner, reviewer },
      },
      operation: "github.pull.review-again.get",
      path: "/graphql",
    }),
  ).data.repository.pullRequest;
  const lower = reviewer.toLowerCase();
  const requested = pull.reviewRequests.nodes.some(
    (request) => request?.requestedReviewer?.login?.toLowerCase() === lower,
  );
  if (requested) return "none";
  let askedAt = Number.NEGATIVE_INFINITY;
  let removedAt = Number.NEGATIVE_INFINITY;
  for (const item of pull.timelineItems.nodes) {
    if (item?.requestedReviewer?.login?.toLowerCase() !== lower) continue;
    const at = Date.parse(item.createdAt);
    if (item.__typename === "ReviewRequestedEvent") {
      askedAt = Math.max(askedAt, at);
    } else if (item.actor?.login?.toLowerCase() === lower) {
      removedAt = Math.max(removedAt, at);
    }
  }
  const reviews = await feedbackReviews(
    pull.decision.nodes[0] ?? undefined,
    pull.reviews.nodes.filter((review) => review !== null),
    askedAt,
    async () => (await target.isRequester?.()) ?? false,
  );
  if (!reviews) return "none";
  const removedSinceReview =
    removedAt > askedAt &&
    reviews.every((review) => removedAt > Date.parse(review.submittedAt ?? ""));
  if (removedSinceReview) return "none";
  const { marked } = target;
  const justMarked = (id: number | null, kind: "review" | "review_body") =>
    marked?.kind === kind && marked.id === id;
  for (const review of reviews) {
    const comments = review.comments.nodes.filter(
      (comment) => comment !== null,
    );
    if (comments.length < review.comments.totalCount) return "none";
    const bodyMarked =
      justMarked(review.databaseId, "review_body") ||
      markedBy(review, target.botUserId);
    const bodyCounts = review.body.trim() !== "" || comments.length === 0;
    if (bodyCounts && !bodyMarked) return "none";
    const commentsMarked = comments.every(
      (comment) =>
        justMarked(comment.databaseId, "review") ||
        markedBy(comment, target.botUserId),
    );
    if (!commentsMarked) return "none";
  }
  return pullRequestRequiredChecksPass(pull) ? "ready" : "checks";
}

export function pullRequestRequiredChecksPass(
  pull: z.output<typeof requiredChecksSchema>,
): boolean {
  const required = new Set<string>([
    ...(pull.baseRef?.refUpdateRule?.requiredStatusCheckContexts ?? []).filter(
      (context): context is string => Boolean(context),
    ),
    ...(pull.baseRef?.rules.nodes ?? []).flatMap(
      (rule) =>
        rule?.parameters?.requiredStatusChecks?.map((check) => check.context) ??
        [],
    ),
  ]);
  const rollup = pull.commits.nodes[0]?.commit.statusCheckRollup;
  const contexts = (rollup?.contexts.nodes ?? []).filter(
    (context) => context !== null,
  );
  return requiredChecksPass(
    required,
    contexts,
    rollup?.contexts.pageInfo.hasNextPage ?? false,
  );
}

export async function readGitHubRequiredChecksPass(
  read: GitHubRead,
  target: { name: string; number: number; owner: string },
): Promise<boolean> {
  const { name, number, owner } = target;
  const pull = requiredChecksReadSchema.parse(
    await read({
      body: {
        ...PULL_REQUEST_REQUIRED_CHECKS,
        variables: { name, number, owner },
      },
      operation: "github.pull.required-checks.get",
      path: "/graphql",
    }),
  ).data.repository.pullRequest;
  return pullRequestRequiredChecksPass(pull);
}

const HELD_ASK_TTL_MS = 3 * 24 * 60 * 60 * 1000;

const heldAskSchema = z.object({
  at: z.iso.datetime(),
  reason: z.enum(["checks", "handled"]),
  reviewer: z.string().min(1),
  marked: z
    .object({ id: z.number(), kind: z.enum(["review", "review_body"]) })
    .optional(),
});

export type GitHubHeldReviewAsk = z.output<typeof heldAskSchema>;

function heldAskKey(target: {
  number: number;
  repositoryFullName: string;
}): string {
  return `pull-request-review-again:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

export async function holdGitHubReviewAsk(
  state: PluginState,
  target: { number: number; repositoryFullName: string },
  ask: GitHubHeldReviewAsk,
): Promise<void> {
  await state.set(
    heldAskKey(target),
    heldAskSchema.parse(ask),
    HELD_ASK_TTL_MS,
  );
}

export async function readHeldGitHubReviewAsk(
  state: PluginState,
  target: { number: number; repositoryFullName: string },
): Promise<GitHubHeldReviewAsk | undefined> {
  const saved = heldAskSchema.safeParse(await state.get(heldAskKey(target)));
  return saved.success ? saved.data : undefined;
}

export async function dropHeldGitHubReviewAsk(
  state: PluginState,
  target: { number: number; repositoryFullName: string },
  reviewer?: string,
): Promise<void> {
  if (reviewer !== undefined) {
    const held = await readHeldGitHubReviewAsk(state, target);
    if (held?.reviewer.toLowerCase() !== reviewer.toLowerCase()) return;
  }
  await state.delete(heldAskKey(target));
}

export type GitHubReviewAskReason = "checks" | "handled" | "question";

const ASKED_TTL_MS = 60 * 60 * 1000;

const SHOWN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const askedSchema = z.object({
  at: z.iso.datetime(),
  reason: z.enum(["handled", "question"]).optional(),
  reviewer: z.string().min(1),
  shown: z.boolean().optional(),
});

export type GitHubReviewAsked = z.output<typeof askedSchema>;

function askedKey(target: {
  number: number;
  repositoryFullName: string;
}): string {
  return `pull-request-review-asked:${target.repositoryFullName.toLowerCase()}#${target.number}`;
}

export async function markGitHubReviewAsked(
  state: PluginState,
  target: { number: number; repositoryFullName: string },
  asked: GitHubReviewAsked,
): Promise<void> {
  await state.set(
    askedKey(target),
    askedSchema.parse(asked),
    asked.shown ? SHOWN_TTL_MS : ASKED_TTL_MS,
  );
}

export async function readGitHubReviewAsked(
  state: PluginState,
  target: { number: number; repositoryFullName: string },
): Promise<GitHubReviewAsked | undefined> {
  const saved = askedSchema.safeParse(await state.get(askedKey(target)));
  return saved.success ? saved.data : undefined;
}
