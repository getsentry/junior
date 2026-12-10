import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GITHUB_PULL_REQUEST_PATCH_TASK } from "../src/pull-request-patches";
import { recordJuniorPullRequest } from "./code-index";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import { mswServer } from "./msw";
import {
  createPluginHarness,
  signedRequest,
  type PluginHarness,
} from "./plugin-harness";

const HEAD_SHA = "1111111111111111111111111111111111111111";
const BOT = "sentry-junior[bot]";

/** A push to pull request 946 by `sender`. */
function pushRequest(input: { draft: boolean; sender: string }): Request {
  return signedRequest({
    deliveryId: `synchronize-${input.sender}`,
    eventName: "pull_request",
    body: {
      action: "synchronize",
      installation: { id: 456 },
      repository: { full_name: "getsentry/junior", id: 1 },
      sender: { login: input.sender, type: "Bot" },
      pull_request: {
        base: { ref: "main" },
        created_at: "2026-07-01T12:00:00.000Z",
        draft: input.draft,
        head: { ref: "feat/push", sha: HEAD_SHA },
        html_url: "https://github.com/getsentry/junior/pull/946",
        id: 9460,
        mergeable: null,
        merged: false,
        number: 946,
        state: "open",
        title: "feat(push): Push",
        updated_at: "2026-07-02T12:00:00.000Z",
        user: { login: BOT },
      },
    },
  });
}

describe("merge conflict check after Junior's push", () => {
  let fixture: GitHubFixture;
  let h: PluginHarness;
  let stacks: () => Response;
  /** When the pull request opened, its latest activity by a person. */
  let openedAt: Date;

  const conflicts = () =>
    h.published.filter(
      (event) => event.eventType === "pull_request.merge_conflict",
    );

  /** Deliver the push, then run its merge state patch. */
  async function push(input: { draft: boolean; sender: string }) {
    await h.deliver(pushRequest(input));
    const patches = h.startedTasks.filter(
      (task) => task.name === GITHUB_PULL_REQUEST_PATCH_TASK,
    );
    h.startedTasks.splice(0, h.startedTasks.length, ...patches);
    await h.runStartedTasks();
  }

  beforeEach(async () => {
    fixture = await createGitHubFixture();
    h = createPluginHarness(fixture);
    stacks = () => HttpResponse.json([]);
    openedAt = new Date();
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    vi.stubEnv("GITHUB_APP_ID", "123");
    vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    vi.stubEnv(
      "GITHUB_APP_BOT_EMAIL",
      "1234+sentry-junior[bot]@users.noreply.github.com",
    );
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
        "https://api.github.com/repos/getsentry/junior/pulls/946/commits",
        () => HttpResponse.json([]),
      ),
      http.get("https://api.github.com/repos/getsentry/junior/stacks", () =>
        stacks(),
      ),
      http.post("https://api.github.com/graphql", async ({ request }) => {
        const { query } = (await request.json()) as { query: string };
        if (query.includes("PullRequestConflictHistory")) {
          return HttpResponse.json({
            data: {
              repository: {
                pullRequest: {
                  createdAt: openedAt.toISOString(),
                  reviewDecision: null,
                  baseChanges: { nodes: [] },
                  discussion: { nodes: [] },
                  pushes: { nodes: [] },
                },
              },
            },
          });
        }
        return HttpResponse.json({
          data: {
            p0: {
              pullRequest: {
                commits: { nodes: [] },
                databaseId: null,
                headRefOid: HEAD_SHA,
                latestOpinionatedReviews: { nodes: [] },
                mergeable: "CONFLICTING",
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                updatedAt: "2026-07-02T12:00:00.000Z",
              },
            },
          },
        });
      }),
    );
    await recordJuniorPullRequest(fixture, {
      number: 946,
      updatedAt: new Date(),
    });
  });

  afterEach(async () => {
    await fixture.close();
    vi.unstubAllEnvs();
  });

  it("publishes the conflict that Junior's push left, also on a draft, with its stack", async () => {
    stacks = () =>
      HttpResponse.json([{ number: 7, pull_requests: [{ number: 946 }] }]);
    await push({ draft: true, sender: BOT });

    expect(conflicts()).toEqual([
      expect.objectContaining({
        eventKey: `github:merge-conflict:getsentry/junior#946:${HEAD_SHA}`,
        identifier: "getsentry/junior#946",
        data: {
          baseBranch: "main",
          headSha: HEAD_SHA,
          pullRequest: 946,
          repo: "getsentry/junior",
          stack: 7,
          url: "https://github.com/getsentry/junior/pull/946",
        },
      }),
      expect.objectContaining({ identifier: "getsentry/junior" }),
    ]);
  });

  it.each([
    ["is in no stack", () => HttpResponse.json([])],
    [
      "is in a repository that cannot use stacks",
      () => HttpResponse.json({ message: "Not Found" }, { status: 404 }),
    ],
  ])("says that a pull request that %s has none", async (_case, answer) => {
    stacks = answer;
    await push({ draft: false, sender: BOT });
    expect(conflicts()[0]?.data).toMatchObject({ stack: false });
  });

  it("publishes the conflict without a stack when the stack read fails", async () => {
    stacks = () => HttpResponse.json({ message: "Boom" }, { status: 500 });
    await push({ draft: false, sender: BOT });
    expect(conflicts()).toHaveLength(2);
    expect(conflicts()[0]?.data).not.toHaveProperty("stack");
    expect(h.heartbeatLogs).toContainEqual([
      "warn",
      "GitHub pull request stack read failed",
    ]);
  });

  it("counts Junior's push as activity on a pull request that people left", async () => {
    openedAt = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    await push({ draft: false, sender: BOT });
    expect(conflicts()).toHaveLength(2);
  });

  it("leaves a conflict after a person's push on a draft to the other checks", async () => {
    await push({ draft: true, sender: "jane" });
    expect(await h.cache.get("pulls:getsentry/junior#946")).toMatchObject({
      mergeable: false,
    });
    expect(conflicts()).toEqual([]);
  });
});
