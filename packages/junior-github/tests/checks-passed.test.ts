import { createHmac, generateKeyPairSync } from "node:crypto";
import {
  eventMatches,
  type EventInput,
  type EventMatch,
  type EventPublisher,
  type PluginTaskStartInput,
} from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { githubPlugin } from "../src/index";
import { GITHUB_COMMIT_CHECKS_TASK } from "../src/webhooks/commit-checks-task";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import { installationTokenResponse, mswServer } from "./msw";
import { memoryCache, passThroughHttpCache } from "./plugin-harness";

const HEAD_SHA = "abcdef1234567890abcdef1234567890abcdef12";

interface Suite {
  app: { slug: string };
  conclusion: string | null;
  id: number;
  latest_check_runs_count: number;
  status: string;
  updated_at?: string;
}

interface CheckRun {
  annotations: Array<ReturnType<typeof annotation>>;
  name: string;
}

function annotation(annotationLevel: string, path: string, message: string) {
  return {
    annotationLevel,
    location: { start: { line: 95 } },
    message,
    path,
    title: "rule",
  };
}

function suiteCompleted(
  deliveryId: string,
  suiteId: number,
  conclusion = "success",
  pullRequestHeadSha = HEAD_SHA,
): Request {
  const body = JSON.stringify({
    action: "completed",
    installation: { id: 456 },
    check_suite: {
      app: { name: "GitHub Actions", slug: "github-actions" },
      conclusion,
      head_branch: "feat/green",
      head_sha: HEAD_SHA,
      id: suiteId,
      latest_check_runs_count: 3,
      pull_requests: [
        {
          base: { repo: { id: 2001, name: "junior", url: "u" } },
          head: {
            ref: "feat/green",
            repo: { id: 2001, name: "junior", url: "u" },
            sha: pullRequestHeadSha,
          },
          number: 946,
        },
      ],
    },
    repository: {
      full_name: "getsentry/junior",
      id: 2001,
      name: "junior",
      owner: { login: "getsentry" },
    },
  });
  return new Request("https://example.test/api/webhooks/github", {
    method: "POST",
    headers: {
      "x-github-delivery": deliveryId,
      "x-github-event": "check_suite",
      "x-hub-signature-256": `sha256=${createHmac("sha256", "test-secret")
        .update(body)
        .digest("hex")}`,
    },
    body,
  });
}

function pullRequestChanged(
  deliveryId: string,
  action: string,
  draft: boolean,
  updatedAt: string,
): Request {
  const body = JSON.stringify({
    action,
    installation: { id: 456 },
    number: 946,
    pull_request: {
      base: { ref: "main" },
      body: "",
      created_at: "2026-01-01T00:00:00Z",
      draft,
      head: { ref: "feat/green", sha: HEAD_SHA },
      html_url: "https://github.com/getsentry/junior/pull/946",
      id: 946_000,
      merged: false,
      number: 946,
      state: "open",
      title: "Green",
      updated_at: updatedAt,
      user: { login: "octocat" },
    },
    repository: {
      full_name: "getsentry/junior",
      id: 2001,
      name: "junior",
      owner: { login: "getsentry" },
    },
    sender: { login: "octocat" },
  });
  return new Request("https://example.test/api/webhooks/github", {
    method: "POST",
    headers: {
      "x-github-delivery": deliveryId,
      "x-github-event": "pull_request",
      "x-hub-signature-256": `sha256=${createHmac("sha256", "test-secret")
        .update(body)
        .digest("hex")}`,
    },
    body,
  });
}

describe("commit check events on check suite webhooks", () => {
  let fixture: GitHubFixture;
  let cache: ReturnType<typeof memoryCache>;
  let suites: Suite[];
  let suiteReads: number;
  let pullRequestReads: number;
  let matchKeyReads: number;
  let checkRuns: CheckRun[];
  let warningReads: number;
  let warningsHead: string;
  let published: EventInput[];
  let delivered: Map<string, EventInput>;
  let watch: { events: string[]; match?: EventMatch };
  let started: PluginTaskStartInput[];

  const watches = (event: EventInput) =>
    event.identifier === "getsentry/junior#946" &&
    watch.events.includes(event.eventType) &&
    eventMatches(watch.match, event.data);

  const events: EventPublisher = {
    async hasMatch(candidates) {
      return candidates.some(watches);
    },
    async neededMatchKeys(input) {
      matchKeyReads += 1;
      const watched =
        input.identifiers.includes("getsentry/junior#946") &&
        input.eventTypes.some((type) => watch.events.includes(type));
      return watched ? Object.keys(watch.match ?? {}) : [];
    },
    async publish(event) {
      published.push(event);
      if (!watches(event)) return { startedWork: false };
      const key = `${event.identifier}\0${event.eventKey}`;
      if (!delivered.has(key)) delivered.set(key, event);
      return { startedWork: true };
    },
  };

  const users = {
    async readIdentity() {
      return undefined;
    },
  };

  async function runStartedTasks(): Promise<void> {
    const byKey = new Map<string, PluginTaskStartInput>();
    for (const task of started.splice(0)) {
      if (task.name !== GITHUB_COMMIT_CHECKS_TASK) continue;
      if (!byKey.has(task.key)) byKey.set(task.key, task);
    }
    for (const task of byKey.values()) {
      const definition = githubPlugin().tasks?.[task.name];
      if (!definition?.payload) throw new Error(`No task ${task.name}`);
      await definition.run({
        cache,
        db: fixture.db(),
        events,
        log: { error() {}, info() {}, warn() {} },
        payload: definition.payload.parse(task.payload),
        users,
      });
    }
  }

  async function handle(request: Request): Promise<void> {
    const [route] = githubPlugin().hooks!.routes!({
      httpCache: passThroughHttpCache,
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
        async objectChanged() {},
      },
      cache,
      codeChanges: fixture.codeIndex.codeChanges,
      db: fixture.db(),
      events,
      log: { error() {}, info() {}, warn() {} },
      plugin: { name: "github" },
      tasks: {
        async start(input: PluginTaskStartInput) {
          started.push(input);
        },
      },
      users,
    });
    const response = await route.handler(request);
    expect(response.status).toBe(202);
  }

  async function deliver(
    deliveryId: string,
    suiteId: number,
    conclusion?: string,
    pullRequestHeadSha?: string,
  ): Promise<void> {
    await deliverWebhook(deliveryId, suiteId, conclusion, pullRequestHeadSha);
    await runStartedTasks();
  }

  async function deliverWebhook(
    deliveryId: string,
    suiteId: number,
    conclusion?: string,
    pullRequestHeadSha?: string,
  ): Promise<void> {
    await handle(
      suiteCompleted(deliveryId, suiteId, conclusion, pullRequestHeadSha),
    );
  }

  const publishedTypes = () => published.map((event) => event.eventType);
  const passed = () =>
    [...delivered.values()].filter(
      (event) => event.eventType === "pull_request.checks.passed",
    );

  beforeEach(async () => {
    fixture = await createGitHubFixture();
    cache = memoryCache();
    suiteReads = 0;
    pullRequestReads = 0;
    matchKeyReads = 0;
    checkRuns = [];
    warningReads = 0;
    warningsHead = HEAD_SHA;
    published = [];
    delivered = new Map();
    started = [];
    watch = {
      events: ["pull_request.checks.passed", "pull_request.checks.recovered"],
    };
    suites = [
      {
        app: { slug: "github-actions" },
        conclusion: "success",
        id: 1,
        latest_check_runs_count: 4,
        status: "completed",
      },
      {
        app: { slug: "github-actions" },
        conclusion: "neutral",
        id: 2,
        latest_check_runs_count: 1,
        status: "completed",
      },
      {
        app: { slug: "github-actions" },
        conclusion: "skipped",
        id: 3,
        latest_check_runs_count: 1,
        status: "completed",
      },
      {
        app: { slug: "vercel" },
        conclusion: null,
        id: 4,
        latest_check_runs_count: 0,
        status: "queued",
      },
    ];
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    vi.stubEnv("GITHUB_APP_ID", "123");
    vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", privateKey);
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    vi.stubEnv(
      "GITHUB_APP_BOT_EMAIL",
      "123+sentry-junior[bot]@users.noreply.github.com",
    );
    mswServer.use(
      http.post(
        "https://api.github.com/app/installations/456/access_tokens",
        installationTokenResponse,
      ),
      http.get(
        `https://api.github.com/repos/getsentry/junior/commits/${HEAD_SHA}/check-suites`,
        () => {
          suiteReads += 1;
          return HttpResponse.json({
            check_suites: suites,
            total_count: suites.length,
          });
        },
      ),
      http.get(
        "https://api.github.com/repos/getsentry/junior/pulls/946",
        () => {
          pullRequestReads += 1;
          return HttpResponse.json({
            draft: false,
            user: { login: "octocat" },
          });
        },
      ),
      http.get(
        "https://api.github.com/repos/getsentry/junior/pulls/946/commits",
        () => HttpResponse.json([]),
      ),
      http.post("https://api.github.com/graphql", async ({ request }) => {
        const { variables } = (await request.json()) as {
          variables: { after: string | null };
        };
        warningReads += 1;
        const index = Number(variables.after ?? 0);
        const run = checkRuns[index];
        return HttpResponse.json({
          data: {
            repository: {
              pullRequest: {
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: warningsHead,
                        statusCheckRollup: {
                          contexts: {
                            nodes: [
                              {},
                              ...(run
                                ? [
                                    {
                                      name: run.name,
                                      annotations: { nodes: run.annotations },
                                    },
                                  ]
                                : []),
                            ],
                            pageInfo: {
                              endCursor: String(index + 1),
                              hasNextPage: index + 1 < checkRuns.length,
                            },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }),
      http.get(
        "https://api.github.com/repos/getsentry/junior/check-suites/:suiteId/check-runs",
        () => HttpResponse.json({ check_runs: [] }),
      ),
    );
  });

  afterEach(async () => {
    await fixture.close();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("publishes checks.passed when the last suite passes and the others are green", async () => {
    await deliver("delivery-last", 1);

    expect(suiteReads).toBe(1);
    expect(matchKeyReads).toBe(2);
    expect(publishedTypes()).toEqual([
      "pull_request.checks.recovered",
      "pull_request.checks.recovered",
      "pull_request.checks.passed",
      "pull_request.checks.passed",
      "pull_request.checks.completed",
      "pull_request.checks.completed",
    ]);
    expect(passed()).toEqual([
      expect.objectContaining({
        eventKey: `github:pull_request.checks.passed:getsentry/junior#946:${HEAD_SHA}:3`,
        identifier: "getsentry/junior#946",
        objectType: "code_change",
        trustedSummary: `GitHub PR getsentry/junior#946 all check suites passed for ${HEAD_SHA.slice(0, 12)} on feat/green.`,
        data: expect.objectContaining({
          checkSuiteId: 1,
          commitSha: HEAD_SHA,
          headBranch: "feat/green",
          pullRequest: 946,
          repo: "getsentry/junior",
          suiteConclusion: "success",
        }),
      }),
    ]);
    expect(
      published
        .filter((event) => event.eventType === "pull_request.checks.passed")
        .map((event) => [event.identifier, event.eventKey]),
    ).toEqual([
      [
        "getsentry/junior#946",
        `github:pull_request.checks.passed:getsentry/junior#946:${HEAD_SHA}:3`,
      ],
      [
        "getsentry/junior",
        `github:pull_request.checks.passed:getsentry/junior#946:${HEAD_SHA}:3`,
      ],
    ]);
  });

  it("publishes only checks.recovered while another suite is pending", async () => {
    suites[1] = { ...suites[1], conclusion: null, status: "in_progress" };

    await deliver("delivery-pending", 1);

    expect(suiteReads).toBe(1);
    expect(publishedTypes()).toEqual([
      "pull_request.checks.recovered",
      "pull_request.checks.recovered",
    ]);
  });

  it("publishes checks.passed when the last suite finishes skipped", async () => {
    await deliver("delivery-skipped", 3, "skipped");

    expect(suiteReads).toBe(1);
    expect(publishedTypes()).toEqual([
      "pull_request.checks.passed",
      "pull_request.checks.passed",
      "pull_request.checks.completed",
      "pull_request.checks.completed",
    ]);
  });

  it("waits for a GitHub Actions suite that has no check runs yet", async () => {
    suites.push({
      app: { slug: "github-actions" },
      conclusion: null,
      id: 5,
      latest_check_runs_count: 0,
      status: "queued",
    });

    await deliver("delivery-actions-queued", 1);

    expect(suiteReads).toBe(1);
    expect(publishedTypes()).not.toContain("pull_request.checks.passed");
  });

  it("does not publish checks.passed when another suite failed", async () => {
    suites[2] = { ...suites[2], conclusion: "failure" };

    await deliver("delivery-failed", 1);

    expect(suiteReads).toBe(1);
    expect(publishedTypes()).not.toContain("pull_request.checks.passed");
  });

  it("does not read the suites when nothing matches checks.passed", async () => {
    watch = { events: ["pull_request.checks.recovered"] };
    await deliver("delivery-recovered-only", 1);

    watch = { events: ["pull_request.checks.failed"] };
    await deliver("delivery-unwatched", 1);

    expect(suiteReads).toBe(0);
    expect(publishedTypes()).not.toContain("pull_request.checks.passed");

    watch = { events: ["pull_request.checks.passed"] };
    await deliver("delivery-passed-watched", 1);

    expect(suiteReads).toBe(1);
    expect(passed()).toHaveLength(1);
  });

  it("reads the suites when a checks.passed filter needs a value that loads later", async () => {
    watch = {
      events: ["pull_request.checks.passed"],
      match: { isDraft: false },
    };

    await deliver("delivery-filtered", 1);

    expect(matchKeyReads).toBe(2);
    expect(pullRequestReads).toBe(1);
    expect(suiteReads).toBe(1);
    expect(passed()).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ isDraft: false }),
        eventType: "pull_request.checks.passed",
      }),
    ]);
  });

  it("takes the draft state of check suite events from pull request webhooks", async () => {
    watch = {
      events: ["pull_request.checks.completed"],
      match: { isDraft: true },
    };
    const completedDrafts = () =>
      published
        .filter(
          (event) =>
            event.eventType === "pull_request.checks.completed" &&
            event.identifier === "getsentry/junior#946",
        )
        .map((event) => event.data?.["isDraft"]);

    await handle(
      pullRequestChanged("pr-opened", "opened", true, "2026-01-01T00:00:00Z"),
    );
    await deliver("suite-draft", 1);
    expect(completedDrafts()).toEqual([true]);
    expect(delivered.size).toBe(1);

    await handle(
      pullRequestChanged(
        "pr-ready",
        "ready_for_review",
        false,
        "2026-01-01T00:01:00Z",
      ),
    );
    await deliver("suite-ready", 2);
    expect(completedDrafts()).toEqual([true, false]);
    expect(delivered.size).toBe(1);

    await handle(
      pullRequestChanged(
        "pr-draft-again",
        "converted_to_draft",
        true,
        "2026-01-01T00:02:00Z",
      ),
    );
    await deliver("suite-draft-again", 3);
    expect(completedDrafts()).toEqual([true, false, true]);

    expect(pullRequestReads).toBe(0);
  });

  it("delivers checks.passed once per head commit when two suites finish green", async () => {
    await deliver("delivery-first", 1);
    await deliver("delivery-second", 2);

    expect(suiteReads).toBe(2);
    expect(
      publishedTypes().filter((type) => type === "pull_request.checks.passed"),
    ).toHaveLength(4);
    expect(passed()).toHaveLength(1);
    expect(
      [...delivered.values()].filter(
        (event) => event.eventType === "pull_request.checks.recovered",
      ),
    ).toHaveLength(2);
  });

  it("reads the suites and the pull request once for a burst of suites on one commit", async () => {
    watch = {
      events: ["pull_request.checks.passed"],
      match: { isDraft: false },
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-02T12:00:00.500Z"));
    suites[0] = { ...suites[0]!, updated_at: "2026-07-02T12:00:00Z" };
    suites[1] = { ...suites[1]!, updated_at: "2026-07-02T12:00:02Z" };
    suites[2] = { ...suites[2]!, updated_at: "2026-07-02T11:59:00Z" };

    await deliverWebhook("delivery-1", 1);
    vi.setSystemTime(new Date("2026-07-02T12:00:02.500Z"));
    await deliverWebhook("delivery-2", 2, "neutral");
    await deliverWebhook("delivery-3", 3, "skipped");

    expect(suiteReads).toBe(0);
    expect(pullRequestReads).toBe(0);
    expect(
      started
        .filter((task) => task.name === GITHUB_COMMIT_CHECKS_TASK)
        .map((task) => [task.key, task.delaySeconds]),
    ).toEqual([
      [`commit-checks:getsentry/junior:${HEAD_SHA}:356598720`, 10],
      [`commit-checks:getsentry/junior:${HEAD_SHA}:356598720`, 8],
      [`commit-checks:getsentry/junior:${HEAD_SHA}:356598720`, 8],
    ]);
    await runStartedTasks();

    expect(suiteReads).toBe(1);
    expect(pullRequestReads).toBe(1);
    expect(passed()).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          checkSuiteId: 2,
          latestCheckRunsCount: 1,
          suiteConclusion: "neutral",
        }),
      }),
    ]);
  });

  it("delivers checks.passed again when GitHub adds a suite after an early green", async () => {
    const later = suites.slice(1);
    suites = suites.slice(0, 1);
    await deliver("delivery-early", 1);

    suites = [suites[0]!, ...later];
    await deliver("delivery-later", 2);

    expect(passed().map((event) => event.eventKey)).toEqual([
      `github:pull_request.checks.passed:getsentry/junior#946:${HEAD_SHA}:1`,
      `github:pull_request.checks.passed:getsentry/junior#946:${HEAD_SHA}:3`,
    ]);
  });

  it("publishes checks.completed when the last suite finishes and another failed", async () => {
    watch = { events: ["pull_request.checks.completed"] };
    suites[2] = { ...suites[2], conclusion: "failure" };

    await deliver("delivery-completed", 1);

    expect(publishedTypes()).not.toContain("pull_request.checks.passed");
    expect([...delivered.values()]).toEqual([
      expect.objectContaining({
        eventKey: `github:pull_request.checks.completed:getsentry/junior#946:${HEAD_SHA}:3:2`,
        eventType: "pull_request.checks.completed",
        trustedSummary: `GitHub PR getsentry/junior#946 all check suites finished for ${HEAD_SHA.slice(0, 12)} on feat/green: 2 of 3 passed.`,
      }),
    ]);

    await deliver("delivery-completed-failed", 3, "failure");

    expect(delivered.size).toBe(1);

    suites[2] = { ...suites[2], conclusion: "success" };
    await deliver("delivery-rerun", 3, "success");

    expect([...delivered.values()].map((event) => event.eventKey)).toEqual([
      `github:pull_request.checks.completed:getsentry/junior#946:${HEAD_SHA}:3:2`,
      `github:pull_request.checks.completed:getsentry/junior#946:${HEAD_SHA}:3:3`,
    ]);
  });

  it("publishes checks.warned once for the same warnings on changed files", async () => {
    watch = { events: ["pull_request.checks.warned"] };
    checkRuns = [
      {
        name: "lint PR",
        annotations: [
          annotation("WARNING", ".github", "Node.js 20 is deprecated."),
          annotation("NOTICE", "src/api.py", "9 calls on 3 files"),
          annotation("WARNING", "src/api.py", "Return numeric IDs as strings."),
        ],
      },
      {
        name: "types",
        annotations: [annotation("WARNING", "src/late.py", "On page two.")],
      },
    ];

    await deliver("delivery-warned", 1);

    expect(warningReads).toBe(2);
    expect([...delivered.values()]).toEqual([
      expect.objectContaining({
        eventType: "pull_request.checks.warned",
        identifier: "getsentry/junior#946",
        trustedSummary: `GitHub PR getsentry/junior#946 checks finished with 2 warnings on files for ${HEAD_SHA.slice(0, 12)} on feat/green.`,
        untrustedText: [
          "Check warnings:",
          "- src/api.py:95 (lint PR): rule: Return numeric IDs as strings.",
          "- src/late.py:95 (types): rule: On page two.",
        ].join("\n"),
      }),
    ]);

    checkRuns = checkRuns.map((run) => ({
      ...run,
      annotations: run.annotations.map((item) => ({
        ...item,
        location: { start: { line: 120 } },
      })),
    }));
    await deliver("delivery-same-warnings", 1);
    expect(delivered.size).toBe(1);

    checkRuns = checkRuns.slice(0, 1);
    await deliver("delivery-other-warnings", 1);
    expect(delivered.size).toBe(2);
  });

  it("publishes checks.warned when another suite failed", async () => {
    watch = { events: ["pull_request.checks.warned"] };
    suites[2] = { ...suites[2], conclusion: "failure" };
    checkRuns = [
      {
        name: "lint PR",
        annotations: [annotation("WARNING", "src/api.py", "Use strings.")],
      },
    ];

    await deliver("delivery-warned-failed", 1);

    expect(delivered.size).toBe(1);
  });

  it("reads check warnings only when something wants checks.warned", async () => {
    checkRuns = [
      {
        name: "lint PR",
        annotations: [annotation("WARNING", "src/api.py", "Use strings.")],
      },
    ];

    await deliver("delivery-passed-only", 1);

    expect(passed()).toHaveLength(1);
    expect(warningReads).toBe(0);
  });

  it("publishes no checks.warned for runner warnings or an old head", async () => {
    watch = { events: ["pull_request.checks.warned"] };
    checkRuns = [
      {
        name: "lint PR",
        annotations: [annotation("WARNING", ".github", "Node.js 20")],
      },
    ];
    await deliver("delivery-runner-warning", 1);

    checkRuns = [
      {
        name: "lint PR",
        annotations: [annotation("WARNING", "src/api.py", "Use strings.")],
      },
    ];
    warningsHead = "1234567890abcdef1234567890abcdef12345678";
    await deliver("delivery-pushed-since", 1);

    expect(warningReads).toBe(2);
    expect(delivered.size).toBe(0);
  });

  it("does not publish checks.completed while another suite runs", async () => {
    watch = { events: ["pull_request.checks.completed"] };
    suites[1] = { ...suites[1], conclusion: null, status: "in_progress" };

    await deliver("delivery-running", 3, "failure");

    expect(suiteReads).toBe(1);
    expect(publishedTypes()).toEqual([
      "pull_request.checks.failed",
      "pull_request.checks.failed",
    ]);
  });

  it("sends a passing suite of an old commit only to the repository", async () => {
    const newerHead = "1234567890abcdef1234567890abcdef12345678";
    watch = {
      events: [
        "pull_request.checks.completed",
        "pull_request.checks.failed",
        "pull_request.checks.passed",
        "pull_request.checks.recovered",
      ],
    };

    await deliver("delivery-stale-pass", 1, "success", newerHead);

    expect(suiteReads).toBe(0);
    expect(delivered.size).toBe(0);
    expect(
      published.map((event) => [event.eventType, event.identifier]),
    ).toEqual([["pull_request.checks.recovered", "getsentry/junior"]]);

    await deliver("delivery-stale-fail", 1, "failure", newerHead);

    expect([...delivered.values()]).toEqual([
      expect.objectContaining({
        eventType: "pull_request.checks.failed",
        identifier: "getsentry/junior#946",
      }),
    ]);
  });
});
