import { readGitHubDraftChoice } from "../src/pull-request-requesters/draft-choices";
import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { createHmac, generateKeyPairSync } from "node:crypto";
import type {
  PluginThreadInboxItems,
  PluginRoute,
  PluginState,
} from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { juniorGitHubPullRequestRequesters } from "../src/db/schema";
import { githubPlugin } from "../src/index";
import { recordGitHubPullRequestRequester } from "../src/pull-request-requesters/store";
import { recordJuniorPullRequest } from "./code-index";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import { installationTokenResponse, mswServer } from "./msw";
import { passThroughHttpCache } from "./plugin-harness";

const CONVERSATION_ID = "slack:C123:1712345.0001";
const PULL_URL = "https://github.com/getsentry/junior/pull/946";

let delivery = 0;

function signedRequest(body: Record<string, unknown>, eventName: string) {
  const rawBody = JSON.stringify({
    installation: { id: 456 },
    repository: {
      full_name: "getsentry/junior",
      id: 2001,
      name: "junior",
      owner: { login: "getsentry" },
    },
    ...body,
  });
  const signature = `sha256=${createHmac("sha256", "test-secret")
    .update(rawBody)
    .digest("hex")}`;
  delivery += 1;
  return new Request("https://example.test/api/webhooks/github", {
    method: "POST",
    headers: {
      "x-github-delivery": `review-request-${delivery}`,
      "x-github-event": eventName,
      "x-hub-signature-256": signature,
    },
    body: rawBody,
  });
}

const pullRequest = {
  created_at: "2026-07-01T12:00:00Z",
  html_url: PULL_URL,
  id: 1001,
  merged: false,
  number: 946,
  title: "Add the Inbox ask",
  updated_at: "2026-07-01T12:00:00Z",
  user: { login: "sentry-junior[bot]" },
};

function memoryState(): PluginState {
  const values = new Map<string, unknown>();
  return {
    async delete(key) {
      values.delete(key);
    },
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
      values.set(key, value);
    },
    async setIfNotExists(key, value) {
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
    async withLock(_key, _ttlMs, callback) {
      return { acquired: true, value: await callback() };
    },
  };
}

function route(
  fixture: GitHubFixture,
  options: { state?: PluginState; warnings?: string[] } = {},
): PluginRoute {
  const inboxItems: PluginThreadInboxItems = {
    forThread() {
      return {
        async upsert() {},
        async close() {
          return false;
        },
      };
    },
  };
  const [webhook] = githubPlugin().hooks!.routes!({
    httpCache: passThroughHttpCache,
    cache: {
      async getOrLoad(_key, load) {
        return (await load()).value;
      },
      async update() {},
    },
    annotations: {
      forThread() {
        return {
          async upsert() {},
          async remove() {},
          async list() {
            return [];
          },
        };
      },
    },
    codeChanges: fixture.codeIndex.codeChanges,
    db: fixture.db(),
    events: {
      hasMatch: async () => false,
      publish: async () => ({ startedWork: false }),
    },
    log: {
      error() {},
      info() {},
      warn: (message: string) => options.warnings?.push(message),
    },
    plugin: { name: "github" },
    inboxItems,
    state: options.state ?? memoryState(),
    tasks: { async start() {} },
    users: {
      readIdentity: async (identityId: string) =>
        identityId === "identity-requester"
          ? {
              identity: { id: identityId },
              user: {
                identities: [{ handle: "Requester", provider: "github" }],
              },
            }
          : undefined,
    },
  } as never);
  return webhook;
}

async function seedJuniorPullRequest(fixture: GitHubFixture): Promise<void> {
  const at = new Date("2026-07-01T12:00:00.000Z");
  await recordJuniorPullRequest(fixture, {
    threadIds: [CONVERSATION_ID],
    number: 946,
    pullRequestId: "1001",
    repositoryId: "2001",
    updatedAt: at,
  });
  await fixture.db().insert(juniorGitHubPullRequestRequesters).values({
    threadId: CONVERSATION_ID,
    createdAt: at,
    identityId: "identity-requester",
    number: 946,
    repositoryFullName: "getsentry/junior",
    updatedAt: at,
  });
}

describe("review request when a draft is ready", () => {
  beforeEach(() => {
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    vi.stubEnv("GITHUB_APP_ID", "123");
    vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function createDraft(
    fixture: GitHubFixture,
    state: PluginState,
    reviewers?: string[],
    keepDraft = false,
  ): Promise<string[]> {
    const operations: string[] = [];
    const tool = bindPluginTool(
      githubPlugin().hooks!.tools!()["createPullRequest"],
      {
        actor: { platform: "slack", teamId: "T1", userId: "U1" },
        codeChanges: fixture.codeIndex.codeChanges,
        threadId: CONVERSATION_ID,
        db: fixture.db(),
        destination: { platform: "local", threadId: CONVERSATION_ID },
        egress: {
          async fetch({ operation }: { operation: string }) {
            operations.push(operation);
            return operation === "github.pull.create"
              ? Response.json(
                  { draft: true, html_url: PULL_URL, number: 946 },
                  { status: 201 },
                )
              : Response.json({});
          },
        },
        events: { canSubscribe: false, async subscribe() {} },
        log: { error() {}, info() {}, warn() {} },
        plugin: { name: "github" },
        state,
        resolveWorkOwner: async () => ({
          kind: "person",
          identity: { id: "identity-requester", provider: "slack" },
          user: { identities: [{ handle: "Requester", provider: "github" }] },
        }),
        users: {
          replaceSlackMentions: async (value: unknown) => value,
        },
      } as never,
    );
    await tool.execute(
      {
        base: "main",
        draft: true,
        head: "feat/inbox-ask",
        repo: "getsentry/junior",
        title: pullRequest.title,
        ...(reviewers ? { reviewers } : undefined),
        ...(keepDraft ? { when_checks_pass: "keep_draft" } : undefined),
      },
      { toolCallId: `call-${reviewers?.join("-") ?? "requester"}` },
    );
    return operations;
  }

  function readyForReview(sender = "hubot-bot") {
    return signedRequest(
      {
        action: "ready_for_review",
        pull_request: {
          ...pullRequest,
          draft: false,
          head: { ref: "feat/inbox-ask" },
          state: "open",
        },
        sender: { login: sender },
      },
      "pull_request",
    );
  }

  function serveReviewRequests(
    status = 201,
    reviews: { login: string; state: string }[] = [],
    requested: string[] = [],
    removedOwnRequest: string[] = [],
  ): unknown[] {
    const requests: unknown[] = [];
    mswServer.use(
      http.post(
        "https://api.github.com/app/installations/456/access_tokens",
        installationTokenResponse,
      ),
      http.get("https://api.github.com/repos/getsentry/junior/pulls/946", () =>
        HttpResponse.json({
          draft: false,
          html_url: PULL_URL,
          number: 946,
          requested_reviewers: requested.map((login) => ({ login })),
        }),
      ),
      http.post("https://api.github.com/graphql", () =>
        HttpResponse.json({
          data: {
            repository: {
              defaultBranchRef: { name: "main" },
              pullRequest: {
                autoMergeRequest: null,
                baseRef: null,
                baseRefName: "main",
                commits: { nodes: [] },
                headRefOid: "head-1",
                isDraft: false,
                isInMergeQueue: false,
                queueRemovalOrForcePush: { nodes: [] },
                mergeStateStatus: "BLOCKED",
                reviewRequests: { nodes: [] },
                reviews: {
                  nodes: reviews.map((review) => ({
                    author: { __typename: "User", login: review.login },
                    commit: { oid: "head-1" },
                    state: review.state,
                    submittedAt: "2026-07-01T13:00:00Z",
                  })),
                  pageInfo: { hasPreviousPage: false, startCursor: null },
                },
                state: "OPEN",
                timelineItems: {
                  nodes: removedOwnRequest.flatMap((login) => {
                    const user = { __typename: "User", login };
                    return [
                      {
                        __typename: "ReviewRequestedEvent",
                        createdAt: "2026-07-01T10:00:00Z",
                        requestedReviewer: user,
                      },
                      {
                        __typename: "ReviewRequestRemovedEvent",
                        actor: user,
                        createdAt: "2026-07-01T11:00:00Z",
                        requestedReviewer: user,
                      },
                    ];
                  }),
                },
                title: "Add the Inbox notice",
                updatedAt: "2026-07-01T12:00:00Z",
                url: PULL_URL,
              },
            },
          },
        }),
      ),
      http.post(
        "https://api.github.com/repos/getsentry/junior/pulls/946/requested_reviewers",
        async ({ request }) => {
          requests.push(await request.json());
          return HttpResponse.json({}, { status });
        },
      ),
      http.delete(
        "https://api.github.com/repos/getsentry/junior/pulls/946/requested_reviewers",
        async ({ request }) => {
          requests.push({ removed: await request.json() });
          return HttpResponse.json({});
        },
      ),
    );
    return requests;
  }

  it.each([
    { expected: ["Requester"], name: "the requester", reviewers: undefined },
    {
      expected: ["octocat"],
      name: "the named reviewers",
      reviewers: ["octocat"],
    },
  ])(
    "asks $name to review a draft only when it becomes ready",
    async ({ expected, reviewers }) => {
      const fixture = await createGitHubFixture();
      const requests = serveReviewRequests();
      try {
        const state = memoryState();
        const operations = await createDraft(fixture, state, reviewers);
        expect(operations).not.toContain("github.pull.request_reviewers");

        const response = await route(fixture, { state }).handler(
          readyForReview(),
        );
        expect(response.status).toBe(202);
        expect(requests).toEqual([{ reviewers: expected }]);
      } finally {
        await fixture.close();
      }
    },
  );

  it.each([
    {
      expected: [],
      name: "does not ask the requester who approved the draft",
      reviewers: undefined,
      reviews: [{ login: "requester", state: "APPROVED" }],
    },
    {
      expected: [],
      name: "does not ask the requester who removed their own review request",
      removedOwnRequest: ["Requester"],
      reviewers: undefined,
      reviews: [],
    },
    {
      expected: [{ reviewers: ["hubot"] }],
      name: "asks only the named reviewers who did not remove their own review request",
      removedOwnRequest: ["octocat"],
      reviewers: ["octocat", "hubot"],
      reviews: [],
    },
    {
      expected: [],
      name: "neither asks nor removes the requester who marked the draft ready",
      requested: ["Requester"],
      reviewers: undefined,
      reviews: [],
      sender: "requester",
    },
    {
      expected: [{ reviewers: ["hubot"] }],
      name: "does not ask the named reviewer who marked the draft ready",
      reviewers: ["octocat", "hubot"],
      reviews: [],
      sender: "Octocat",
    },
    {
      expected: [{ reviewers: ["hubot"] }],
      name: "asks only the named reviewers who did not review the draft",
      reviewers: ["octocat", "hubot"],
      reviews: [{ login: "octocat", state: "COMMENTED" }],
    },
    {
      expected: [{ reviewers: ["Requester"] }],
      name: "asks the requester whose review was dismissed",
      reviewers: undefined,
      reviews: [
        { login: "Requester", state: "COMMENTED" },
        { login: "Requester", state: "DISMISSED" },
      ],
    },
  ])(
    "$name",
    async ({
      expected,
      removedOwnRequest,
      requested,
      reviewers,
      reviews,
      sender,
    }) => {
      const fixture = await createGitHubFixture();
      const requests = serveReviewRequests(
        201,
        reviews,
        requested,
        removedOwnRequest,
      );
      try {
        const state = memoryState();
        await createDraft(fixture, state, reviewers);

        await route(fixture, { state }).handler(readyForReview(sender));
        expect(requests).toEqual(expected);
      } finally {
        await fixture.close();
      }
    },
  );

  it("keeps the named reviewers when a draft create call is replayed", async () => {
    const fixture = await createGitHubFixture();
    const requests = serveReviewRequests();
    try {
      const state = memoryState();
      const set = state.set.bind(state);
      let dropped = false;
      state.set = async (key, value, ttlMs) => {
        if (!dropped && key.startsWith("pull-request-draft-reviewers:")) {
          dropped = true;
          throw new Error("state write failed");
        }
        await set(key, value, ttlMs);
      };
      await createDraft(fixture, state, ["octocat"]);
      await createDraft(fixture, state, ["octocat"]);

      await route(fixture, { state }).handler(readyForReview());
      expect(requests).toEqual([{ reviewers: ["octocat"] }]);
    } finally {
      await fixture.close();
    }
  });

  it("saves the requester's choice for a new draft", async () => {
    const fixture = await createGitHubFixture();
    try {
      const state = memoryState();
      await createDraft(fixture, state, undefined, true);
      expect(
        await readGitHubDraftChoice(state, {
          number: 946,
          repositoryFullName: "getsentry/junior",
        }),
      ).toBe("keep_draft");
    } finally {
      await fixture.close();
    }
  });

  it("does not ask for a review of a pull request that Junior only updated", async () => {
    const fixture = await createGitHubFixture();
    const requests = serveReviewRequests();
    try {
      await recordGitHubPullRequestRequester(fixture.db(), {
        identityId: "identity-requester",
        number: 946,
        repositoryFullName: "getsentry/junior",
      });

      const response = await route(fixture).handler(readyForReview());
      expect(response.status).toBe(202);
      expect(requests).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("keeps the delivery when GitHub rejects the review request", async () => {
    const fixture = await createGitHubFixture();
    serveReviewRequests(422);
    try {
      await seedJuniorPullRequest(fixture);
      const warnings: string[] = [];
      const response = await route(fixture, { warnings }).handler(
        readyForReview(),
      );
      expect(response.status).toBe(202);
      expect(warnings).toEqual(["GitHub pull request review request failed"]);
    } finally {
      await fixture.close();
    }
  });
});
