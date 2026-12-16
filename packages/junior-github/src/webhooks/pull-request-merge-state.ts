import * as z from "zod";
import { issueInstallationToken } from "../credential-support.js";
import {
  PULL_REQUEST_NEXT_ACTION,
  PULL_REQUEST_REVIEWS_BEFORE,
} from "../graphql-documents.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import {
  type GitHubInstallationEnv,
  PULL_REQUEST_READ_PERMISSIONS,
  splitRepository,
} from "./installation-requests.js";

const timestampSchema = z.iso.datetime({ offset: true });

function nodesSchema<T extends z.ZodType>(node: T) {
  return z
    .array(node.nullable())
    .transform((items) =>
      items.filter((item): item is NonNullable<typeof item> => item !== null),
    );
}

const actorSchema = z
  .object({ __typename: z.string(), login: z.string().min(1) })
  .nullable();
const reviewsSchema = z.object({
  pageInfo: z.object({
    hasPreviousPage: z.boolean(),
    startCursor: z.string().nullable(),
  }),
  nodes: nodesSchema(
    z.object({
      author: actorSchema,
      state: z.string(),
      submittedAt: timestampSchema.nullable(),
    }),
  ),
});
const userLoginSchema = z
  .object({ __typename: z.string(), login: z.string().min(1).optional() })
  .nullable();

const nextActionSchema = z.object({
  data: z.object({
    repository: z.object({
      defaultBranchRef: z.object({ name: z.string() }).nullable(),
      pullRequest: z.object({
        autoMergeRequest: z.object({}).nullable(),
        baseRef: z
          .object({
            associatedPullRequests: z.object({ totalCount: z.number() }),
          })
          .nullable(),
        baseRefName: z.string(),
        commits: z.object({
          nodes: nodesSchema(
            z.object({ commit: z.object({ committedDate: timestampSchema }) }),
          ),
        }),
        headRefOid: z.string(),
        isDraft: z.boolean(),
        isInMergeQueue: z.boolean(),
        queueRemovalOrForcePush: z.object({
          nodes: nodesSchema(
            z.discriminatedUnion("__typename", [
              z.object({
                __typename: z.literal("RemovedFromMergeQueueEvent"),
                createdAt: timestampSchema,
                reason: z.string(),
              }),
              z.object({ __typename: z.literal("HeadRefForcePushedEvent") }),
            ]),
          ),
        }),
        mergeStateStatus: z.string(),
        reviewDecision: z
          .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
          .nullish(),
        reviewRequests: z.object({
          nodes: nodesSchema(z.object({ requestedReviewer: userLoginSchema })),
        }),
        reviews: reviewsSchema,
        state: z.enum(["CLOSED", "MERGED", "OPEN"]),
        timelineItems: z.object({
          nodes: nodesSchema(
            z.discriminatedUnion("__typename", [
              z.object({
                __typename: z.literal("IssueComment"),
                author: actorSchema,
                createdAt: timestampSchema,
              }),
              z.object({
                __typename: z.literal("ReadyForReviewEvent"),
                actor: actorSchema,
                createdAt: timestampSchema,
              }),
              z.object({
                __typename: z.literal("ReviewRequestedEvent"),
                createdAt: timestampSchema,
                requestedReviewer: userLoginSchema,
              }),
              z.object({
                __typename: z.literal("ReviewRequestRemovedEvent"),
                actor: actorSchema,
                createdAt: timestampSchema,
                requestedReviewer: userLoginSchema,
              }),
            ]),
          ),
        }),
        title: z.string(),
        updatedAt: timestampSchema,
        url: z.string().url(),
      }),
    }),
  }),
});

const reviewsPageSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({ reviews: reviewsSchema }),
    }),
  }),
});

export interface GitHubPullRequestActivity {
  at: Date;
  kind: "author" | "readyForReview" | "reviewRequest" | "reviewRequestRemoved";
  login: string;
  review?: string;
}

export interface GitHubPullRequestMergeState {
  activity: GitHubPullRequestActivity[];
  autoMerge: boolean;
  baseOpen: boolean;
  baseRefName: string;
  draft: boolean;
  headCommittedAt?: Date;
  headSha: string;
  inMergeQueue: boolean;
  mergeQueueFailed: boolean;
  requesterApproved: boolean;
  mergeableState?: string;
  requestedReviewers: string[];
  reviewRequestLogins: string[];
  reviewPending: boolean;
  reviewedBy: string[];
  reviewOutcome?: "approved" | "changesRequested";
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
  state: "closed" | "merged" | "open";
  title: string;
  updatedAt: string;
  url: string;
}

function restLogin(actor: { __typename: string; login: string }): string {
  return actor.__typename === "Bot" ? `${actor.login}[bot]` : actor.login;
}

type Review = z.output<typeof reviewsSchema>["nodes"][number];

export async function loadPullRequestMergeState(
  env: GitHubInstallationEnv,
  pullRequest: { number: number; repositoryFullName: string },
  requesterLogin: string | undefined,
): Promise<GitHubPullRequestMergeState> {
  const { owner, name } = splitRepository(
    pullRequest.repositoryFullName,
    "pull request merge state",
  );
  const token = await issueInstallationToken({
    ...env,
    permissions: PULL_REQUEST_READ_PERMISSIONS,
    repositories: [name],
  });
  const variables = { name, number: pullRequest.number, owner };
  const query = async (
    document: typeof PULL_REQUEST_NEXT_ACTION,
    extra?: { before: string },
  ) =>
    await githubGraphqlRequest({
      body: { ...document, variables: { ...variables, ...extra } },
      token: token.token,
    });
  const readRepository = async () =>
    nextActionSchema.parse(await query(PULL_REQUEST_NEXT_ACTION)).data
      .repository;
  const repository = await readRepository();
  let pull = repository.pullRequest;
  const open = pull.state === "OPEN" && !pull.isDraft;
  const unknown = (status: string) => status === "UNKNOWN";
  if (open && !pull.autoMergeRequest && unknown(pull.mergeStateStatus)) {
    pull = (await readRepository()).pullRequest;
  }
  const reviews: Review[] = [...pull.reviews.nodes];
  let page = pull.reviews.pageInfo;
  while (open && page.hasPreviousPage && page.startCursor) {
    const older = reviewsPageSchema.parse(
      // oxlint-disable-next-line no-await-in-loop -- Each page starts at the cursor of the page after it.
      await query(PULL_REQUEST_REVIEWS_BEFORE, { before: page.startCursor }),
    ).data.repository.pullRequest.reviews;
    reviews.unshift(...older.nodes);
    page = older.pageInfo;
  }

  const activity: GitHubPullRequestActivity[] = [];
  for (const item of pull.timelineItems.nodes) {
    if (item.__typename === "IssueComment" && item.author) {
      activity.push({
        at: new Date(item.createdAt),
        kind: "author",
        login: restLogin(item.author),
      });
    } else if (item.__typename === "ReadyForReviewEvent" && item.actor) {
      activity.push({
        at: new Date(item.createdAt),
        kind: "readyForReview",
        login: restLogin(item.actor),
      });
    } else if (
      item.__typename === "ReviewRequestedEvent" &&
      item.requestedReviewer?.login
    ) {
      activity.push({
        at: new Date(item.createdAt),
        kind: "reviewRequest",
        login: item.requestedReviewer.login,
      });
    } else if (
      item.__typename === "ReviewRequestRemovedEvent" &&
      item.requestedReviewer?.login &&
      item.actor &&
      restLogin(item.actor).toLowerCase() ===
        item.requestedReviewer.login.toLowerCase()
    ) {
      activity.push({
        at: new Date(item.createdAt),
        kind: "reviewRequestRemoved",
        login: item.requestedReviewer.login,
      });
    }
  }
  for (const review of reviews) {
    if (review.author && review.submittedAt) {
      activity.push({
        at: new Date(review.submittedAt),
        kind: "author",
        login: restLogin(review.author),
        review: review.state,
      });
    }
  }

  const mergeableState = unknown(pull.mergeStateStatus)
    ? undefined
    : pull.mergeStateStatus.toLowerCase();
  const headCommittedAt = pull.commits.nodes[0]?.commit.committedDate;
  const queueRemoval = pull.queueRemovalOrForcePush.nodes[0];
  const state: GitHubPullRequestMergeState = {
    activity,
    autoMerge: Boolean(pull.autoMergeRequest),
    baseOpen:
      pull.baseRefName !== repository.defaultBranchRef?.name &&
      (pull.baseRef?.associatedPullRequests.totalCount ?? 0) > 0,
    baseRefName: pull.baseRefName,
    draft: pull.isDraft,
    ...(headCommittedAt
      ? { headCommittedAt: new Date(headCommittedAt) }
      : undefined),
    headSha: pull.headRefOid,
    inMergeQueue: pull.isInMergeQueue,
    mergeQueueFailed:
      queueRemoval?.__typename === "RemovedFromMergeQueueEvent" &&
      queueRemoval.reason === "failed_checks" &&
      Date.parse(queueRemoval.createdAt) >=
        (headCommittedAt ? Date.parse(headCommittedAt) : 0),
    ...(mergeableState ? { mergeableState } : undefined),
    requesterApproved: false,
    requestedReviewers: pull.reviewRequests.nodes.flatMap((request) =>
      request.requestedReviewer?.__typename === "User" &&
      request.requestedReviewer.login
        ? [request.requestedReviewer.login]
        : [],
    ),
    ...(pull.reviewDecision
      ? { reviewDecision: pull.reviewDecision }
      : undefined),
    reviewPending: pull.reviewRequests.nodes.length > 0,
    reviewRequestLogins: pull.reviewRequests.nodes.flatMap((request) =>
      request.requestedReviewer?.login ? [request.requestedReviewer.login] : [],
    ),
    reviewedBy: [],
    state:
      pull.state === "MERGED"
        ? "merged"
        : pull.state === "OPEN"
          ? "open"
          : "closed",
    title: pull.title,
    updatedAt: pull.updatedAt,
    url: pull.url,
  };
  const latest = new Map<string, Review>();
  for (const review of reviews) {
    if (
      review.author &&
      review.state !== "COMMENTED" &&
      review.state !== "PENDING"
    ) {
      latest.set(review.author.login.toLowerCase(), review);
    }
  }
  const login = requesterLogin?.toLowerCase();
  const requesterReview = login ? latest.get(login) : undefined;
  state.requesterApproved = requesterReview?.state === "APPROVED";
  if (!open) return state;

  const latestSubmitted = new Map<string, string>();
  for (const review of reviews) {
    if (review.author && review.submittedAt && review.state !== "PENDING") {
      latestSubmitted.set(review.author.login.toLowerCase(), review.state);
    }
  }
  state.reviewedBy = [...latestSubmitted].flatMap(([login, reviewState]) =>
    reviewState === "DISMISSED" ? [] : [login],
  );
  const reviewStates = [...latest.values()].map((review) => review.state);
  if (reviewStates.includes("CHANGES_REQUESTED")) {
    state.reviewOutcome = "changesRequested";
  } else if (reviewStates.includes("APPROVED")) {
    state.reviewOutcome = "approved";
  }
  return state;
}

export function withRequestedReview(
  state: GitHubPullRequestMergeState,
  request: {
    at: Date;
    login: string;
    requestedReviewers: string[];
    updatedAt: string;
  },
): GitHubPullRequestMergeState | undefined {
  const lower = request.login.toLowerCase();
  const has = (logins: string[]) =>
    logins.some((login) => login.toLowerCase() === lower);
  if (!has(request.requestedReviewers)) return undefined;
  const add = (logins: string[]) =>
    has(logins) ? logins : [...logins, request.login];
  return {
    ...state,
    activity: [
      ...state.activity,
      { at: request.at, kind: "reviewRequest", login: request.login },
    ],
    requestedReviewers: add(state.requestedReviewers),
    reviewPending: true,
    reviewRequestLogins: add(state.reviewRequestLogins),
    updatedAt: request.updatedAt,
  };
}
