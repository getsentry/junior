import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { vi } from "vitest";
import { mswServer } from "./msw";
import { signedRequest } from "./plugin-harness";

export function pullRequestResponse(input: {
  headSha: string;
  mergeable: boolean | null;
  mergeableState: string;
  updatedAt?: string;
}) {
  return {
    base: { ref: "main" },
    draft: false,
    head: { ref: "feat/idle", sha: input.headSha },
    html_url: "https://github.com/getsentry/junior/pull/946",
    mergeable: input.mergeable,
    mergeable_state: input.mergeableState,
    state: "open",
    updated_at: input.updatedAt ?? "2026-07-02T12:00:00.000Z",
  };
}

export function cardNode(pull: ReturnType<typeof pullRequestResponse>) {
  return {
    additions: 1,
    assignees: { nodes: [] },
    author: { login: "jane" },
    baseRefName: pull.base.ref,
    body: "",
    changedFiles: 1,
    commits: { nodes: [] },
    databaseId: 9460,
    deletions: 1,
    headRefName: pull.head.ref,
    headRefOid: pull.head.sha,
    isDraft: pull.draft,
    isInMergeQueue: false,
    mergeable:
      pull.mergeable === null
        ? "UNKNOWN"
        : pull.mergeable
          ? "MERGEABLE"
          : "CONFLICTING",
    merged: false,
    number: 946,
    reviewRequests: { nodes: [] },
    state: "OPEN",
    title: "feat: Idle",
    updatedAt: pull.updated_at,
    url: pull.html_url,
  };
}

export function pullRequestRequest(
  deliveryId: string,
  action: string,
  pull: Omit<ReturnType<typeof pullRequestResponse>, "mergeable"> & {
    mergeable: boolean | null;
  },
): Request {
  return signedRequest({
    deliveryId,
    eventName: "pull_request",
    body: {
      action,
      installation: { id: 456 },
      repository: { full_name: "getsentry/junior", id: 1 },
      pull_request: {
        ...pull,
        created_at: "2026-07-01T12:00:00.000Z",
        id: 9460,
        merged: false,
        number: 946,
        title: "feat: Idle",
        user: { login: "jane" },
      },
    },
  });
}

export function commentRequest(deliveryId: string): Request {
  return signedRequest({
    deliveryId,
    eventName: "issue_comment",
    body: {
      action: "created",
      installation: { id: 456 },
      repository: { full_name: "getsentry/junior" },
      issue: {
        number: 946,
        pull_request: {
          url: "https://api.github.com/repos/getsentry/junior/pulls/946",
        },
      },
      comment: { body: "Any update?", id: 4001, user: { login: "jane" } },
    },
  });
}

export interface ConflictGitHub {
  duringPullRequestRead: (() => Promise<void>) | undefined;
  pullRequest: ReturnType<typeof pullRequestResponse>;
  pullRequestReads: number;
  reactions: number;
  restReads: number;
}

export function mockConflictGitHub(): ConflictGitHub {
  const github: ConflictGitHub = {
    duringPullRequestRead: undefined,
    pullRequest: pullRequestResponse({
      headSha: "1111111111111111111111111111111111111111",
      mergeable: false,
      mergeableState: "dirty",
    }),
    pullRequestReads: 0,
    reactions: 0,
    restReads: 0,
  };
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  vi.stubEnv("GITHUB_APP_ID", "123");
  vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
  mswServer.use(
    http.post(
      "https://api.github.com/app/installations/456/access_tokens",
      () =>
        HttpResponse.json({
          expires_at: "2027-01-01T00:00:00.000Z",
          token: "installation-token",
        }),
    ),
    http.get(
      "https://api.github.com/repos/getsentry/junior/pulls/946",
      async () => {
        github.restReads += 1;
        const hook = github.duringPullRequestRead;
        github.duringPullRequestRead = undefined;
        await hook?.();
        return HttpResponse.json(github.pullRequest);
      },
    ),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      const { operationName } = (await request.clone().json()) as {
        operationName?: string;
      };
      if (
        operationName !== "PullRequestCards" &&
        operationName !== "PullRequestHeadFacts"
      ) {
        return undefined;
      }
      github.pullRequestReads += 1;
      return HttpResponse.json({
        data: { p0: { pullRequest: cardNode(github.pullRequest) } },
      });
    }),
    http.post(
      "https://api.github.com/repos/getsentry/junior/issues/comments/4001/reactions",
      () => {
        github.reactions += 1;
        return HttpResponse.json({ id: 1 });
      },
    ),
    http.get(
      "https://api.github.com/repos/getsentry/junior/pulls/946/commits",
      () => HttpResponse.json([]),
    ),
    http.get("https://api.github.com/repos/getsentry/junior/stacks", () =>
      HttpResponse.json([]),
    ),
  );
  return github;
}
