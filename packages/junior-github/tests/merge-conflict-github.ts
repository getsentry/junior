/**
 * GitHub's side of merge conflict checks on getsentry/junior#946, for the
 * webhook and heartbeat tests.
 */
import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { vi } from "vitest";
import { mswServer } from "./msw";
import { signedRequest } from "./plugin-harness";

export function pullRequestResponse(input: {
  headSha: string;
  mergeable: boolean | null;
  mergeableState: string;
}) {
  return {
    base: { ref: "main" },
    draft: false,
    head: { ref: "feat/idle", sha: input.headSha },
    html_url: "https://github.com/getsentry/junior/pull/946",
    mergeable: input.mergeable,
    mergeable_state: input.mergeableState,
    state: "open",
  };
}

/** A signed conversation comment on pull request 946. */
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

/** What GitHub answers for 946, and what the plugin read from it. */
export interface ConflictGitHub {
  /** Runs once, in the next read of the pull request. */
  duringPullRequestRead: (() => Promise<void>) | undefined;
  pullRequest: ReturnType<typeof pullRequestResponse>;
  pullRequestReads: number;
  reactions: number;
}

/** Stub the App's env and GitHub's answers for 946, which conflicts. */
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
        github.pullRequestReads += 1;
        const hook = github.duringPullRequestRead;
        github.duringPullRequestRead = undefined;
        await hook?.();
        return HttpResponse.json(github.pullRequest);
      },
    ),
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
  );
  return github;
}
