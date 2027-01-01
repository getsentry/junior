import {
  Kind,
  parse,
  print,
  visit,
  type DocumentNode,
  type SelectionNode,
  type VariableNode,
} from "@0no-co/graphql.web";

export interface GitHubGraphqlOperation {
  operationName: string;
  query: string;
}

function operation(document: DocumentNode): GitHubGraphqlOperation {
  const [definition] = document.definitions;
  if (definition?.kind !== Kind.OPERATION_DEFINITION || !definition.name) {
    throw new Error(
      "GitHub GraphQL document must start with a named operation",
    );
  }
  return { operationName: definition.name.value, query: print(document) };
}

function githubGraphql(source: string): GitHubGraphqlOperation {
  return operation(parse(source));
}

export const ADD_REVIEW_REACTION = githubGraphql(`
  mutation AddReviewReaction($subjectId: ID!, $content: ReactionContent!) {
    addReaction(input: { subjectId: $subjectId, content: $content }) {
      reaction { content }
    }
  }
`);

export const REMOVE_REVIEW_REACTION = githubGraphql(`
  mutation RemoveReviewReaction($subjectId: ID!, $content: ReactionContent!) {
    removeReaction(input: { subjectId: $subjectId, content: $content }) {
      reaction { content }
    }
  }
`);

export const REVIEW_REACTIONS = githubGraphql(`
  query ReviewReactions($subjectId: ID!) {
    node(id: $subjectId) {
      ... on PullRequestReview {
        reactionGroups {
          content
          reactors(first: 100) { nodes { ... on Bot { databaseId } } }
        }
      }
    }
  }
`);

export const MARK_PULL_REQUEST_READY_FOR_REVIEW = githubGraphql(`
  mutation MarkPullRequestReadyForReview($id: ID!) {
    result: markPullRequestReadyForReview(input: { pullRequestId: $id }) {
      pullRequest { isDraft }
    }
  }
`);

export const CONVERT_PULL_REQUEST_TO_DRAFT = githubGraphql(`
  mutation ConvertPullRequestToDraft($id: ID!) {
    result: convertPullRequestToDraft(input: { pullRequestId: $id }) {
      pullRequest { isDraft }
    }
  }
`);

export const VERIFIED_DOMAIN_EMAILS = githubGraphql(`
  query VerifiedDomainEmails($login: String!, $organization: String!) {
    user(login: $login) {
      databaseId
      login
      organizationVerifiedDomainEmails(login: $organization)
    }
  }
`);

export const REVIEW_THREAD_OWNERSHIP = githubGraphql(`
  query ReviewThreadOwnership($threadId: ID!) {
    node(id: $threadId) {
      ... on PullRequestReviewThread {
        id
        isResolved
        comments(first: 1) { nodes { url } }
        pullRequest {
          number
          url
          repository { nameWithOwner }
          author { ... on Bot { databaseId } }
        }
      }
    }
  }
`);

export const PULL_REQUEST_REVIEW_THREADS = githubGraphql(`
  query PullRequestReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        reviewThreads(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            isResolved
            comments(first: 1) { nodes { databaseId } }
          }
        }
      }
    }
  }
`);

export const RESOLVE_REVIEW_THREAD = githubGraphql(`
  mutation ResolveReviewThread($threadId: ID!) {
    resolveReviewThread(input: { threadId: $threadId }) {
      thread { id isResolved }
    }
  }
`);

export const PULL_REQUEST_CHECKS = githubGraphql(`
  query PullRequestChecks($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        mergeStateStatus
        reviewDecision
        autoMergeRequest { enabledAt }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on CheckRun {
                      name
                      status
                      conclusion
                      isRequired(pullRequestNumber: $number)
                    }
                    ... on StatusContext {
                      context
                      state
                      isRequired(pullRequestNumber: $number)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`);

export const PULL_REQUEST_CHECK_WARNINGS = githubGraphql(`
  query PullRequestCheckWarnings(
    $owner: String!
    $name: String!
    $number: Int!
    $after: String
  ) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        commits(last: 1) {
          nodes {
            commit {
              oid
              statusCheckRollup {
                contexts(first: 100, after: $after) {
                  pageInfo { hasNextPage endCursor }
                  nodes {
                    ... on CheckRun {
                      name
                      annotations(first: 50) {
                        nodes {
                          annotationLevel
                          path
                          title
                          message
                          location { start { line } }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`);

export const PULL_REQUEST_DRAFT_READINESS = githubGraphql(`
  query PullRequestDraftReadiness(
    $owner: String!
    $name: String!
    $number: Int!
    $githubExpression: String!
    $rootExpression: String!
    $docsExpression: String!
    $agentsExpression: String!
    $after: String
  ) {
    repository(owner: $owner, name: $name) {
      github: object(expression: $githubExpression) { ... on Blob { text } }
      root: object(expression: $rootExpression) { ... on Blob { text } }
      docs: object(expression: $docsExpression) { ... on Blob { text } }
      agents: object(expression: $agentsExpression) { ... on Blob { text } }
      pullRequest(number: $number) {
        id
        baseRefName
        baseRef {
          refUpdateRule { requiredStatusCheckContexts }
          rules(first: 100) {
            nodes {
              parameters {
                ... on RequiredStatusChecksParameters { requiredStatusChecks { context } }
              }
            }
          }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
        files(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { path }
        }
      }
    }
  }
`);

const PULL_REQUEST_MERGEABILITY = githubGraphql(`
  query PullRequestMergeability($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { number state mergeable headRefOid baseRefName url }
    }
  }
`);

export const PULL_REQUEST_CONFLICT_HISTORY = githubGraphql(`
  query PullRequestConflictHistory($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        createdAt
        reviewDecision
        pushes: timelineItems(last: 100, itemTypes: [PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT]) {
          nodes {
            __typename
            ... on PullRequestCommit { commit { committedDate author { user { login } } } }
            ... on HeadRefForcePushedEvent { createdAt actor { __typename } }
          }
        }
        discussion: timelineItems(last: 50, itemTypes: [PULL_REQUEST_REVIEW, ISSUE_COMMENT]) {
          nodes {
            __typename
            ... on PullRequestReview { submittedAt author { __typename } }
            ... on IssueComment { createdAt author { __typename } }
          }
        }
        baseChanges: timelineItems(last: 10, itemTypes: [AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT, BASE_REF_CHANGED_EVENT]) {
          nodes {
            __typename
            ... on AutomaticBaseChangeSucceededEvent { createdAt actor { __typename } }
            ... on BaseRefChangedEvent { createdAt actor { __typename } }
          }
        }
      }
    }
  }
`);

export const PULL_REQUEST_NEXT_ACTION = githubGraphql(`
  query PullRequestNextAction($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      defaultBranchRef { name }
      pullRequest(number: $number) {
        autoMergeRequest { enabledAt }
        baseRefName
        baseRef { associatedPullRequests(states: [OPEN]) { totalCount } }
        commits(last: 1) { nodes { commit { committedDate } } }
        headRefOid
        isDraft
        isInMergeQueue
        queueRemovalOrForcePush: timelineItems(last: 1, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT, HEAD_REF_FORCE_PUSHED_EVENT]) {
          nodes {
            __typename
            ... on RemovedFromMergeQueueEvent { createdAt reason }
          }
        }
        mergeStateStatus
        reviewDecision
        state
        title
        updatedAt
        url
        reviewRequests(first: 100) {
          nodes {
            requestedReviewer { __typename ... on User { login } ... on Bot { login } }
          }
        }
        reviews(last: 100) {
          pageInfo { hasPreviousPage startCursor }
          nodes { ...NextActionReview }
        }
        timelineItems(last: 100, itemTypes: [ISSUE_COMMENT, READY_FOR_REVIEW_EVENT, REVIEW_REQUESTED_EVENT, REVIEW_REQUEST_REMOVED_EVENT]) {
          nodes {
            __typename
            ... on IssueComment { createdAt author { __typename login } }
            ... on ReadyForReviewEvent { createdAt actor { __typename login } }
            ... on ReviewRequestedEvent {
              createdAt
              requestedReviewer { __typename ... on User { login } }
            }
            ... on ReviewRequestRemovedEvent {
              createdAt
              actor { __typename login }
              requestedReviewer { __typename ... on User { login } }
            }
          }
        }
      }
    }
  }

  fragment NextActionReview on PullRequestReview {
    state
    submittedAt
    author { __typename login }
  }
`);

export const PULL_REQUEST_REQUIRED_CHECKS = githubGraphql(`
  query PullRequestRequiredChecks($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        baseRefName
        baseRef {
          refUpdateRule { requiredStatusCheckContexts }
          rules(first: 100) {
            nodes {
              parameters {
                ... on RequiredStatusChecksParameters { requiredStatusChecks { context } }
              }
            }
          }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`);

export const PULL_REQUEST_REVIEW_AGAIN = githubGraphql(`
  query PullRequestReviewAgain($owner: String!, $name: String!, $number: Int!, $reviewer: String!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        baseRefName
        baseRef {
          refUpdateRule { requiredStatusCheckContexts }
          rules(first: 100) {
            nodes {
              parameters {
                ... on RequiredStatusChecksParameters { requiredStatusChecks { context } }
              }
            }
          }
        }
        reviewRequests(first: 100) {
          nodes { requestedReviewer { __typename ... on User { login } } }
        }
        timelineItems(last: 100, itemTypes: [REVIEW_REQUESTED_EVENT]) {
          nodes {
            ... on ReviewRequestedEvent {
              createdAt
              requestedReviewer { __typename ... on User { login } }
            }
          }
        }
        decision: reviews(last: 1, author: $reviewer, states: [APPROVED, CHANGES_REQUESTED, DISMISSED]) {
          nodes { ...FeedbackReview }
        }
        reviews(last: 20, author: $reviewer, states: [COMMENTED]) {
          nodes { ...FeedbackReview }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on CheckRun { name status conclusion }
                    ... on StatusContext { context state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  fragment FeedbackReview on PullRequestReview {
    databaseId
    state
    submittedAt
    body
    ...FeedbackReactors
    comments(first: 100) {
      totalCount
      nodes { databaseId ...FeedbackReactors }
    }
  }

  fragment FeedbackReactors on Reactable {
    reactionGroups {
      content
      reactors(first: 100) { nodes { ... on Bot { databaseId } } }
    }
  }
`);

export const PULL_REQUEST_REVIEWS_BEFORE = githubGraphql(`
  query PullRequestReviewsBefore($owner: String!, $name: String!, $number: Int!, $before: String!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        reviews(last: 100, before: $before) {
          pageInfo { hasPreviousPage startCursor }
          nodes { ...NextActionReview }
        }
      }
    }
  }

  fragment NextActionReview on PullRequestReview {
    state
    submittedAt
    author { __typename login }
  }
`);

const PULL_REQUEST_LIFECYCLE = githubGraphql(`
  query PullRequestLifecycles($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      databaseId
      nameWithOwner
      pullRequest(number: $number) { ...Lifecycle }
    }
  }

  fragment Lifecycle on PullRequest {
    assignees(first: 20) { nodes { login } }
    author { __typename login }
    closedAt
    createdAt
    databaseId
    headRefName
    isDraft
    merged
    mergedAt
    number
    state
    title
    updatedAt
  }
`);

export function pullRequestLifecycles(count: number): GitHubGraphqlOperation {
  const indexes = Array.from({ length: count }, (_, index) => index);
  const variable = (index: number): VariableNode => ({
    kind: Kind.VARIABLE,
    name: { kind: Kind.NAME, value: `n${index}` },
  });
  return operation(
    visit(parse(PULL_REQUEST_LIFECYCLE.query), {
      OperationDefinition: (node) => ({
        ...node,
        variableDefinitions: node.variableDefinitions?.flatMap((definition) =>
          definition.variable.name.value === "number"
            ? indexes.map((index) => ({
                ...definition,
                variable: variable(index),
              }))
            : [definition],
        ),
      }),
      SelectionSet: (node) => ({
        ...node,
        selections: node.selections.flatMap((selection): SelectionNode[] =>
          selection.kind === Kind.FIELD &&
          selection.name.value === "pullRequest"
            ? indexes.map((index) => ({
                ...selection,
                alias: { kind: Kind.NAME, value: `pr${index}` },
                arguments: (selection.arguments ?? []).map((argument) => ({
                  ...argument,
                  value: variable(index),
                })),
              }))
            : [selection],
        ),
      }),
    }),
  );
}

const PULL_REQUEST_CARD = githubGraphql(`
  query PullRequestCards($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { ...Card }
    }
  }

  fragment Card on PullRequest {
    databaseId
    url
    number
    state
    title
    body
    updatedAt
    author { login }
    isDraft
    isInMergeQueue
    merged
    headRefName
    headRefOid
    baseRefName
    mergeable
    additions
    deletions
    changedFiles
    assignees(first: 5) { nodes { login } }
    reviewRequests(first: 5) {
      nodes {
        requestedReviewer {
          ... on User { login }
          ... on Bot { login }
        }
      }
    }
    reviewDecision
    latestOpinionatedReviews(first: 5, writersOnly: true) {
      nodes { state author { login } }
    }
    commits(last: 1) {
      nodes {
        commit {
          statusCheckRollup {
            contexts(first: 1) {
              checkRunCountsByState { state count }
            }
          }
        }
      }
    }
  }
`);

const PULL_REQUEST_HEAD_FACT = githubGraphql(`
  query PullRequestHeadFacts($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) { ...HeadFacts }
    }
  }

  fragment HeadFacts on PullRequest {
    databaseId
    updatedAt
    headRefOid
    mergeable
    reviewRequests(first: 5) {
      nodes {
        requestedReviewer {
          ... on User { login }
          ... on Bot { login }
        }
      }
    }
    reviewDecision
    latestOpinionatedReviews(first: 5, writersOnly: true) {
      nodes { state author { login } }
    }
    commits(last: 1) {
      nodes {
        commit {
          statusCheckRollup {
            contexts(first: 1) {
              checkRunCountsByState { state count }
            }
          }
        }
      }
    }
  }
`);

function aliasedPullRequests(
  single: GitHubGraphqlOperation,
  count: number,
): GitHubGraphqlOperation {
  const document = parse(single.query);
  const indexes = Array.from({ length: count }, (_, index) => index);
  const indexed = (variable: VariableNode, index: number): VariableNode => ({
    ...variable,
    name: { kind: Kind.NAME, value: `${variable.name.value}${index}` },
  });
  return operation({
    ...document,
    definitions: document.definitions.map((definition) =>
      definition.kind === Kind.OPERATION_DEFINITION
        ? {
            ...definition,
            variableDefinitions: indexes.flatMap((index) =>
              (definition.variableDefinitions ?? []).map((variable) => ({
                ...variable,
                variable: indexed(variable.variable, index),
              })),
            ),
            selectionSet: {
              ...definition.selectionSet,
              selections: indexes.flatMap((index) =>
                definition.selectionSet.selections.map((selection) => {
                  const renamed = visit(selection, {
                    Variable: (variable) => indexed(variable, index),
                  });
                  return renamed.kind === Kind.FIELD
                    ? {
                        ...renamed,
                        alias: { kind: Kind.NAME, value: `p${index}` },
                      }
                    : renamed;
                }),
              ),
            },
          }
        : definition,
    ),
  });
}

export function pullRequestCards(count: number): GitHubGraphqlOperation {
  return aliasedPullRequests(PULL_REQUEST_CARD, count);
}

export function pullRequestHeadFacts(count: number): GitHubGraphqlOperation {
  return aliasedPullRequests(PULL_REQUEST_HEAD_FACT, count);
}

export function pullRequestConflictHistories(
  count: number,
): GitHubGraphqlOperation {
  return aliasedPullRequests(PULL_REQUEST_CONFLICT_HISTORY, count);
}

export function pullRequestMergeabilities(
  count: number,
): GitHubGraphqlOperation {
  return aliasedPullRequests(PULL_REQUEST_MERGEABILITY, count);
}
