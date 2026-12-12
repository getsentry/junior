import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { generateKeyPairSync } from "node:crypto";
import {
  EgressAuthRequired,
  type RelatedWorkThread,
  type PluginSandbox,
  type PluginStoredTokens,
  type SandboxPrepareHookContext,
  type PluginWorkOwner,
  type ToolRegistrationHookContext,
  type WorkspacePrepareHookContext,
} from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { githubPlugin } from "../src/index";
import {
  gitHooksPath,
  REPOSITORY_HOOK_NAMES,
  repositoryHook,
} from "../src/git-config";
import { gitHubDeploymentSourceResource } from "../src/events/deployment";
import { gitHubIssueResource } from "../src/events/issue";
import { gitHubPullRequestResource } from "../src/events/pull-request";
import { gitHubReleaseSourceResource } from "../src/events/release";
import { gitHubRepositoryResource } from "../src/events/repository";
import type { GitHubDb } from "../src/db/database";
import { createGitHubFixture, type GitHubFixture } from "./github-db";
import { mswServer } from "./msw";
import { memoryCache } from "./plugin-harness";

const ORIGINAL_ENV = { ...process.env };

let dbFixture: GitHubFixture;
let db: GitHubDb;

beforeAll(async () => {
  dbFixture = await createGitHubFixture();
  db = dbFixture.db();
});

afterAll(async () => {
  await dbFixture.close();
});

class TestTokenStore {
  private refreshLock = Promise.resolve();
  private tokens = new Map<string, PluginStoredTokens>();

  async get(
    userId: string,
    provider: string,
  ): Promise<PluginStoredTokens | undefined> {
    const tokens = this.tokens.get(this.key(userId, provider));
    return tokens ? structuredClone(tokens) : undefined;
  }

  async set(
    userId: string,
    provider: string,
    tokens: PluginStoredTokens,
  ): Promise<void> {
    this.tokens.set(this.key(userId, provider), structuredClone(tokens));
  }

  async withRefresh<T>(callback: () => Promise<T>): Promise<T> {
    const previous = this.refreshLock;
    let release: () => void;
    this.refreshLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await callback();
    } finally {
      release!();
    }
  }

  private key(userId: string, provider: string): string {
    return `${provider}:${userId}`;
  }
}

type TestActor = {
  email?: string;
  fullName?: string;
  name?: string;
  platform?: string;
  teamId?: string;
  userId?: string;
  userName?: string;
};

// A pull request needs a requester, so pull request tests run as a person.
const PULL_REQUEST_REQUESTER: TestActor = {
  fullName: "Pat Requester",
  platform: "slack",
  teamId: "T1",
  userId: "U0PATREQ",
  userName: "pat",
};

function beforeToolContext(
  actor: TestActor,
  actors?: TestActor[],
  resolveActor?: ToolRegistrationHookContext["users"]["resolveActor"],
  workspaces: ToolRegistrationHookContext["workspaces"] = {
    active: async () => undefined,
    findByRepository: async () => [],
  },
) {
  const env: Record<string, string> = {};
  let blocked:
    | { kind: "deny" | "redirect"; message: string; reason?: string }
    | undefined;

  return {
    ctx: {
      decision: {
        deny(message: string) {
          blocked = { kind: "deny", message };
        },
        redirect(message: string, options?: { reason?: string }) {
          blocked = { kind: "redirect", message, reason: options?.reason };
        },
        replaceInput() {},
      },
      juniorRoot: "/vercel/sandbox/.junior",
      env: {
        get(key: string) {
          return env[key];
        },
        set(key: string, value: string) {
          env[key] = value;
        },
      },
      log: {
        error() {},
        info() {},
        warn() {},
      },
      plugin: { name: "github" },
      db,
      actor,
      ...(actors ? { actors } : undefined),
      users: {
        resolveActor: resolveActor ?? (async () => undefined),
      },
      workspaces,
      tool: {
        input: { command: "git commit -m test" } as Record<string, unknown>,
        name: "bash",
        runsCommands: true,
      },
    },
    env,
    get blocked() {
      return blocked;
    },
  };
}

const NO_REQUESTER_ERROR =
  "Cannot open a pull request: no person or Automation run asked for this work. Do not retry. Report it as blocked";

const pluginLog = {
  error() {},
  info() {},
  warn() {},
};

/**
 * Sandbox that runs commands on this host in a temp dir, with Git's global
 * config file in that dir, so tests run the real sandboxPrepare command.
 */
async function localSandbox() {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");

  const dir = mkdtempSync(join(tmpdir(), "junior-github-sandbox-"));
  const gitConfigPath = join(dir, ".gitconfig");
  const calls: string[] = [];
  const sandbox: PluginSandbox = {
    juniorRoot: dir,
    root: dir,
    async readFile() {
      calls.push("readFile");
      return null;
    },
    async run(input) {
      calls.push(`run ${input.cmd}`);
      const result = spawnSync(input.cmd, input.args ?? [], {
        encoding: "utf8",
        env: { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: gitConfigPath },
      });
      return {
        exitCode: result.status ?? 1,
        stderr: result.stderr,
        stdout: result.stdout,
      };
    },
    async writeFile() {
      calls.push("writeFile");
    },
  };
  return { calls, dir, gitConfigPath, sandbox };
}

/**
 * Run sandboxPrepare in a local sandbox and seed a commit message file, so
 * tests execute the real generated hooks instead of asserting on script text.
 */
async function prepareCommitMsgHookFixture(initialMessage: string) {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");

  const { dir, sandbox } = await localSandbox();
  await githubPlugin().hooks?.sandboxPrepare?.({
    db,
    log: pluginLog,
    plugin: { name: "github" },
    sandbox,
  } as SandboxPrepareHookContext);

  const hookPath = join(gitHooksPath(dir), "prepare-commit-msg");
  const messagePath = join(dir, "COMMIT_EDITMSG");
  writeFileSync(messagePath, initialMessage);

  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "sentry-junior[bot]",
    GIT_AUTHOR_EMAIL: "bot@example.com",
    JUNIOR_GIT_AUTHOR_NAME: "sentry-junior[bot]",
    JUNIOR_GIT_AUTHOR_EMAIL: "bot@example.com",
    JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS:
      "Co-Authored-By: Bob Steer <bob@example.com>\nCo-Authored-By: Carol Steer <carol@example.com>",
  };

  return {
    dir,
    hookPath,
    juniorRoot: dir,
    messagePath,
    runHook: () => spawnSync("sh", [hookPath, messagePath], { cwd: dir, env }),
  };
}

type CapturedRequest = {
  body?: unknown;
  headers: Record<string, string>;
  method: string;
  url: string;
};

async function captureRequest(request: Request): Promise<CapturedRequest> {
  const text = await request.text();
  let body: unknown;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return {
    url: request.url,
    method: request.method,
    headers: Object.fromEntries(request.headers.entries()),
    ...(text ? { body } : undefined),
  };
}

function cloneStateValue<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function mockGitHubInstallationApi(): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  mswServer.use(
    http.get(
      "https://api.github.com/app/installations/:installationId",
      async ({ request }) => {
        requests.push(await captureRequest(request));
        return HttpResponse.json({
          permissions: {
            contents: "write",
            issues: "write",
            metadata: "read",
            pull_requests: "read",
            workflows: "write",
          },
        });
      },
    ),
    http.post(
      "https://api.github.com/app/installations/:installationId/access_tokens",
      async ({ request }) => {
        requests.push(await captureRequest(request));
        return HttpResponse.json({
          token: "installation-token",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        });
      },
    ),
  );
  return requests;
}

function mockGitHubUserApi(input?: {
  payload?: Record<string, unknown>;
  status?: number;
}): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  mswServer.use(
    http.get("https://api.github.com/user", async ({ request }) => {
      requests.push(await captureRequest(request));
      return HttpResponse.json(
        input?.payload ?? {
          id: 12345,
          login: "actor",
          html_url: "https://github.com/actor",
        },
        { status: input?.status ?? 200 },
      );
    }),
  );
  return requests;
}

function mockGitHubUserEmailsApi(input: {
  payload: unknown;
  status?: number;
}): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  mswServer.use(
    http.get("https://api.github.com/user/emails", async ({ request }) => {
      requests.push(await captureRequest(request));
      return HttpResponse.json(input.payload as Record<string, unknown>, {
        status: input.status ?? 200,
      });
    }),
  );
  return requests;
}

async function resolveGitHubOAuthAccount(
  plugin: ReturnType<typeof githubPlugin>,
) {
  return await plugin.hooks?.resolveOAuthAccount?.({
    db,
    log: pluginLog,
    plugin: { name: "github" },
    tokenResponse: {},
    tokens: {
      accessToken: "user-token",
      refreshToken: "refresh-token",
    },
  });
}

function mockGitHubRefresh(
  status: number,
  payload: Record<string, unknown>,
): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  mswServer.use(
    http.post(
      "https://github.com/login/oauth/access_token",
      async ({ request }) => {
        requests.push(await captureRequest(request));
        return HttpResponse.json(payload, { status });
      },
    ),
  );
  return requests;
}

async function grantForEgress(input: {
  bodyText?: string;
  method: string;
  operation?: string;
  url: string;
}) {
  const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
  return await plugin.hooks?.grantForEgress?.({
    db,
    log: pluginLog,
    plugin: { name: "github" },
    request: {
      ...(input.bodyText !== undefined
        ? { bodyText: input.bodyText }
        : undefined),
      method: input.method,
      ...(input.operation ? { operation: input.operation } : undefined),
      url: input.url,
    },
  });
}

function githubToolsContext(input?: {
  actor?: TestActor;
  conversationId?: string;
  threadLink?: string;
  egressFetch?: (request: {
    operation: string;
    provider: string;
    request: Request;
  }) => Promise<Response>;
  /** Core's related-work search. By default it finds nothing. */
  findRelated?: (search: {
    query: string;
    repository?: string;
  }) => RelatedWorkThread[];
  resolveActor?: ToolRegistrationHookContext["users"]["resolveActor"];
  findLinkedHandle?: ToolRegistrationHookContext["users"]["findLinkedHandle"];
  replaceSlackMentions?: ToolRegistrationHookContext["users"]["replaceSlackMentions"];
  /** Overrides the host's work owner. By default a person runs the Turn. */
  workOwner?: PluginWorkOwner | undefined;
  source?: ToolRegistrationHookContext["source"];
  stateSet?: (input: { key: string; value: unknown }) => Promise<void> | void;
  subscribe?: ToolRegistrationHookContext["events"]["subscribe"];
}) {
  const conversationId = input?.conversationId ?? "local:test:github-tool";
  const state = new Map<string, unknown>();
  const requests: Array<{
    operation: string;
    provider: string;
    request: Request;
  }> = [];
  return {
    cache: memoryCache(),
    codeChanges: dbFixture.codeIndex.codeChanges,
    db,
    log: pluginLog,
    plugin: { name: "github" },
    ...(input?.actor ? { actor: input.actor } : undefined),
    async resolveWorkOwner(): Promise<PluginWorkOwner | undefined> {
      if (input && "workOwner" in input) return input.workOwner;
      const actor = input?.actor;
      if (!actor || actor.platform === "system") return undefined;
      return { kind: "person", actor, ...(await input?.resolveActor?.()) };
    },
    threadId: conversationId,
    threads: {
      async findRelated(search: { query: string; repository?: string }) {
        return input?.findRelated?.(search) ?? [];
      },
      async search() {
        return [];
      },
    },
    destination: { platform: "local" as const, conversationId },
    source: input?.source ?? {
      kind: "local" as const,
      visibility: "private" as const,
      conversationId,
    },
    embedder: {},
    ...(input?.threadLink
      ? { threadLink: { url: input.threadLink } }
      : undefined),
    egress: {
      async fetch(request: {
        operation: string;
        provider: string;
        request: Request;
      }) {
        requests.push(request);
        if (input?.egressFetch) {
          return await input.egressFetch(request);
        }
        return new Response(
          JSON.stringify({
            number: 660,
            html_url: "https://github.com/getsentry/junior/issues/660",
          }),
          { status: 201 },
        );
      },
    },
    model: {},
    events: {
      canSubscribe: true,
      subscribe:
        input?.subscribe ??
        (async ({ events }) => ({
          events,
          id: "subscription-1",
        })),
    },
    users: {
      replaceSlackMentions:
        input?.replaceSlackMentions ?? (async (value) => value),
      resolveActor: input?.resolveActor ?? (async () => undefined),
      findLinkedHandle:
        input?.findLinkedHandle ??
        (async () => ({ status: "not_found" }) as const),
    },
    state: {
      async delete(key: string) {
        state.delete(key);
      },
      async get(key: string) {
        return cloneStateValue(state.get(key));
      },
      async set(key: string, value: unknown) {
        await input?.stateSet?.({ key, value });
        state.set(key, cloneStateValue(value));
      },
      async setIfNotExists(key: string, value: unknown) {
        if (state.has(key)) {
          return false;
        }
        state.set(key, cloneStateValue(value));
        return true;
      },
      async withLock<T>(
        _key: string,
        _ttlMs: number,
        callback: () => Promise<T>,
      ) {
        return { acquired: true as const, value: await callback() };
      },
    },
    egressRequests() {
      return requests;
    },
    setState(key: string, value: unknown) {
      state.set(key, cloneStateValue(value));
    },
  };
}

function githubIssueCredentialContext(input: {
  actor?:
    | { platform: "system"; name: string }
    | { type: "user"; userId: string };
  credentialSubjectToken?: {
    account?: { id: string; label?: string; url?: string };
    accessToken: string;
    expiresAt?: number;
    refreshToken: string;
    refreshTokenExpiresAt?: number;
    scope?: string;
  };
  grant: {
    access: "read" | "write";
    name: string;
    reason?: string;
  };
  currentUserToken?: {
    account?: { id: string; label?: string; url?: string };
    accessToken: string;
    expiresAt?: number;
    refreshToken: string;
    refreshTokenExpiresAt?: number;
    scope?: string;
  };
  currentUserTokenReads?: Array<
    | {
        account?: { id: string; label?: string; url?: string };
        accessToken: string;
        expiresAt?: number;
        refreshToken: string;
        refreshTokenExpiresAt?: number;
        scope?: string;
      }
    | undefined
  >;
}) {
  const currentUserReads = [...(input.currentUserTokenReads ?? [])];
  const currentUser = {
    userId: "U123",
    get: vi.fn(async () =>
      currentUserReads.length
        ? currentUserReads.shift()
        : input.currentUserToken,
    ),
    set: vi.fn(),
    withRefresh: vi.fn(async (callback) => await callback()),
  };
  const credentialSubject = {
    userId: "U456",
    get: vi.fn(async () => input.credentialSubjectToken),
    set: vi.fn(),
    withRefresh: vi.fn(async (callback) => await callback()),
  };
  const actor = input.actor ?? { type: "user" as const, userId: "U123" };
  return {
    actor,
    ...(input.credentialSubjectToken
      ? { credentialSubject: { type: "user" as const, userId: "U456" } }
      : undefined),
    grant: input.grant,
    db,
    log: pluginLog,
    plugin: { name: "github" },
    tokens: {
      ...(actor.platform !== "system" ? { currentUser } : undefined),
      ...(input.credentialSubjectToken ? { credentialSubject } : undefined),
    },
  };
}

describe("github plugin", () => {
  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
  });

  it("uses the sandbox-provided curl implementation", () => {
    expect(githubPlugin().manifest?.runtimeDependencies).toEqual([
      { type: "system", package: "gh" },
      { type: "system", package: "jq" },
    ]);
  });

  it("defaults GitHub App permissions and user OAuth scopes to all available app access", () => {
    const plugin = githubPlugin();

    expect(plugin.manifest.oauth?.scope).toBeUndefined();
    expect(plugin.manifest.oauth?.treatEmptyScopeAsUnreported).toBe(true);
  });

  it("maps explicit GitHub App permissions and extra user OAuth scopes", () => {
    const plugin = githubPlugin({
      additionalUserScopes: ["read:org repo", "workflow", "repo"],
      appPermissions: {
        contents: "read",
        discussions: "read",
        issues: "write",
        pull_requests: "write",
        repository_projects: "admin",
      },
    });

    expect(plugin.manifest.oauth?.scope).toBe("read:org repo workflow");
  });

  it("suggests issue and pull request events for repository watches", () => {
    const repository = githubPlugin().events?.resourceTypes.find(
      (resourceType) => resourceType.type === "repository",
    );

    expect(repository).toMatchObject({
      supportedEvents: expect.arrayContaining([
        "deployment.failed",
        "issue.opened",
        "pull_request.opened",
        "pull_request.ready_for_review",
        "pull_request.merged",
      ]),
      suggestedEvents: expect.arrayContaining([
        "issue.opened",
        "pull_request.opened",
        "pull_request.ready_for_review",
        "pull_request.merged",
      ]),
      matchFields: {
        authors: { kind: "string", list: true },
        environment: { kind: "string" },
        headBranch: {
          kind: "string",
          description: "head branch name from the webhook",
        },
        isDraft: {
          kind: "boolean",
          description: "true when the pull request is a draft",
        },
        openerUsername: { kind: "string" },
        workflowId: { kind: "number" },
        workflowPath: { kind: "string" },
      },
    });
  });

  // Event data names the number `pull_request` or `issue`, and the model
  // copies that name into tool arguments.
  it("names pull request and issue numbers the way event data does", () => {
    const inputKeys = Object.fromEntries(
      Object.entries(githubPlugin().hooks?.tools?.() ?? {}).map(
        ([name, tool]) => [
          name,
          Object.keys(
            (tool.inputSchema as { properties?: object }).properties ?? {},
          ),
        ],
      ),
    );
    const pullRequest = expect.arrayContaining(["pull_request"]);
    const issue = expect.arrayContaining(["issue"]);

    expect(inputKeys).toMatchObject({
      commentOnIssue: issue,
      commentOnPullRequest: pullRequest,
      getIssue: issue,
      getPullRequest: pullRequest,
      reactToIssue: issue,
      submitPullRequestReview: pullRequest,
      updateIssue: issue,
      updatePullRequest: pullRequest,
      updatePullRequestFeedback: pullRequest,
    });
    expect(
      Object.keys(inputKeys).filter((name) =>
        inputKeys[name]?.includes("number"),
      ),
    ).toEqual([]);
  });

  it("registers app guidance for pull request events", () => {
    const events = githubPlugin({
      pullRequestEvents: {
        guidance: {
          "pull_request.checks.failed": "Inspect the failed checks.",
        },
      },
    }).events;
    const pullRequest = events?.resourceTypes.find(
      (resourceType) => resourceType.type === "pull_request",
    );

    // Guidance is declared once for each event, with its reach.
    expect(events?.events).toMatchObject({
      "pull_request.checks.failed": {
        reach: { anyOf: ["repo"] },
        guidance: expect.stringMatching(
          /^Fix only failures .* Inspect the failed checks\.$/,
        ),
      },
      "pull_request.comment.created": {
        guidance: expect.stringContaining(
          "exact repo, pull_request, comment_id, and comment_kind from Verified details",
        ),
      },
      "deployment.failed": { reach: "all" },
    });
    expect(pullRequest?.matchFields).toMatchObject({
      authors: {
        kind: "string",
        list: true,
        description:
          "GitHub logins of the commit authors and Co-authored-by people, including bots such as this GitHub App",
      },
      headBranch: {
        kind: "string",
        description: "head branch name from the webhook",
      },
      isDraft: {
        kind: "boolean",
        description: "true when the pull request is a draft",
      },
      openerEmail: {
        kind: "string",
        description:
          "opener email when GitHub sends it; missing on pull requests that this GitHub App opened",
      },
      openerRole: {
        kind: "string",
        description:
          "opener's repository role: admin, maintain, write, triage, read, none (no access, such as most bots), or a custom role name",
      },
      openerUsername: {
        kind: "string",
        description:
          "login of who opened the pull request; on pull requests that this GitHub App opened, the person who asked for it, missing until that person is saved",
      },
    });
  });

  it("registers release source watches", () => {
    const releaseSource = githubPlugin().events?.resourceTypes.find(
      (resourceType) => resourceType.type === "release_source",
    );

    expect(releaseSource).toMatchObject({
      supportedEvents: ["release.published"],
      suggestedEvents: ["release.published"],
    });
  });

  it("declares an identifier shape that fits only its own resource type", () => {
    const repo = "getsentry/junior";
    const built = {
      deployment_source: gitHubDeploymentSourceResource({
        commitSha: "0123456789abcdef0123456789abcdef01234567",
        environment: "Production EU",
        repo,
      }),
      issue: gitHubIssueResource({ number: 208, repo }),
      pull_request: gitHubPullRequestResource({ number: 691, repo }),
      release_source: gitHubReleaseSourceResource({ repo, tag: "v1.2.0" }),
      repository: gitHubRepositoryResource({ repo }),
    };
    const fitting = Object.fromEntries(
      Object.entries(built).map(([type, resource]) => [
        type,
        githubPlugin()
          .events!.resourceTypes.filter((resourceType) =>
            new RegExp(resourceType.identifier!.pattern).test(
              resource.identifier,
            ),
          )
          .map((resourceType) => resourceType.type),
      ]),
    );

    // Issues and pull requests share one number space in a repository.
    expect(fitting).toEqual({
      deployment_source: ["deployment_source"],
      issue: ["issue", "pull_request"],
      pull_request: ["issue", "pull_request"],
      release_source: ["release_source"],
      repository: ["repository"],
    });
  });

  it("names the resource of a github.com page, the inverse of its URL", () => {
    const events = githubPlugin().events!;
    const resources = [
      { identifier: "getsentry/junior", resourceType: "repository" },
      { identifier: "getsentry/junior#691", resourceType: "pull_request" },
      { identifier: "getsentry/junior#208", resourceType: "issue" },
    ];
    for (const resource of resources) {
      expect(events.resourceForUrl!(events.resourceUrl!(resource)!)).toEqual(
        resource,
      );
    }
    expect(
      events.resourceForUrl!(
        "https://github.com/GetSentry/Junior/pull/691/files",
      ),
    ).toEqual({
      identifier: "getsentry/junior#691",
      resourceType: "pull_request",
    });
    for (const url of [
      "https://github.com/getsentry/junior/commit/abc123",
      "https://github.com/getsentry/junior/pull/new",
      "https://gist.github.com/getsentry/junior",
      "https://github.com/getsentry",
      "not a url",
    ]) {
      expect(events.resourceForUrl!(url)).toBeUndefined();
    }
  });

  it("rejects unknown explicit GitHub App permission levels", () => {
    expect(() =>
      githubPlugin({
        appPermissions: {
          issues: "owner" as "write",
        },
      }),
    ).toThrow(
      'githubPlugin appPermissions.issues must be "read", "write", or "admin".',
    );
  });

  it("accepts GitHub permission names without a local permission catalog", () => {
    expect(() =>
      githubPlugin({
        appPermissions: {
          "new-provider-permission": "read",
        },
      }),
    ).not.toThrow();
  });

  it("rejects malformed explicit GitHub App permission names", () => {
    expect(() =>
      githubPlugin({
        appPermissions: {
          "pull requests": "read",
        },
      }),
    ).toThrow(
      'githubPlugin appPermissions contains invalid permission "pull requests".',
    );
  });

  it("selects installation identity for reads and typed resource writes", async () => {
    expect(
      await grantForEgress({
        method: "GET",
        operation: "github.issue.get",
        url: "https://api.github.com/repos/getsentry/junior/issues/449",
      }),
    ).toMatchObject({
      name: "installation-read",
      access: "read",
      reason: "github.api-read",
    });
    expect(
      await grantForEgress({
        method: "POST",
        operation: "github.issue.create",
        url: "https://api.github.com/repos/getsentry/junior/issues",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "PATCH",
        operation: "github.issue.update",
        url: "https://api.github.com/repos/getsentry/junior/issues/780",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "POST",
        operation: "github.pull.create",
        url: "https://api.github.com/repos/getsentry/junior/pulls",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "PATCH",
        operation: "github.pull.update",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/forks",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  it("uses requesting-user credentials for GitHub user-attachment uploads", async () => {
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://uploads.github.com/user-attachments/assets?name=screenshot.png&content_type=image%2Fpng&repository_id=123",
      }),
    ).resolves.toMatchObject({
      name: "user-write",
      access: "write",
      reason: "github.asset-upload",
      requirements: [
        "requesting GitHub user permission to perform this operation",
      ],
    });
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://uploads.github.com/unrelated",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  it("allows workflow dispatch, rerun, and cancellation", async () => {
    expect(
      await grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/actions/workflows/release.yml/dispatches",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/actions/runs/123/rerun",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/actions/runs/123/rerun-failed-jobs",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/actions/jobs/456/rerun",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/actions/runs/123/cancel",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
  });

  it("allows stacked pull request writes that carry only PR numbers", async () => {
    for (const path of ["stacks", "stacks/12/add", "stacks/12/unstack"]) {
      expect(
        await grantForEgress({
          method: "POST",
          url: `https://api.github.com/repos/getsentry/junior/${path}`,
        }),
      ).toMatchObject({
        name: "installation-write",
        access: "write",
        reason: "github.installation-write",
      });
    }
    await expect(
      grantForEgress({
        method: "DELETE",
        url: "https://api.github.com/repos/getsentry/junior/stacks/12",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  it("creates issues with deterministic requester attribution", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const subscribe = vi.fn(async ({ events }) => ({
      events,
      id: "subscription-1",
    }));
    const ctx = githubToolsContext({
      actor: {
        fullName: "David Cramer",
        platform: "slack",
        teamId: "T1",
        userId: "U1",
      },
      conversationId: "slack:C123:1712345.0001",
      source: {
        kind: "slack",
        teamId: "T1",
        channelId: "C123",
        threadTs: "1712345.0001",
        visibility: "public",
      },
      subscribe,
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: "Issue body",
        labels: ["bug", "high-priority"],
      },
      { toolCallId: "call-create-issue" },
    );
    expect(result).toMatchObject({
      target: "createIssue",
      // A person started the Turn, so the result names the Inbox item that
      // asks whether to implement the issue.
      note: expect.stringContaining(
        '"Start a Thread to implement getsentry/junior#660?"',
      ),
      number: 660,
      subscribable: {
        namespace: "github",
        identifier: "getsentry/junior#660",
        type: "issue",
        suggested_events: ["issue.closed", "issue.reopened", "issue.updated"],
        supported_events: [
          "issue.comment.created",
          "issue.opened",
          "issue.closed",
          "issue.reopened",
          "issue.updated",
        ],
      },
      subscription: { events: ["issue.comment.created"], id: "subscription-1" },
      url: "https://github.com/getsentry/junior/issues/660",
    });
    expect(result).not.toHaveProperty("data");
    // The Watch wakes only on comments, and it does not reply on GitHub.
    expect(subscribe).toHaveBeenCalledWith({
      events: ["issue.comment.created"],
      intent: expect.stringContaining("Do not reply on GitHub"),
      resource: expect.objectContaining({
        identifier: "getsentry/junior#660",
        type: "issue",
      }),
    });

    expect(ctx.egressRequests()).toHaveLength(1);
    const request = ctx.egressRequests()[0];
    expect(request).toMatchObject({
      provider: "github",
      operation: "github.issue.create",
    });
    expect(request?.request.method).toBe("POST");
    expect(request?.request.url).toBe(
      "https://api.github.com/repos/getsentry/junior/issues",
    );
    expect(
      Object.fromEntries(request?.request.headers.entries() ?? []),
    ).toEqual(
      expect.objectContaining({
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      }),
    );
    await expect(request?.request.json()).resolves.toEqual({
      title: "Typed issue",
      body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia **David Cramer**.\n<!-- junior-request-attribution:end -->",
      labels: ["bug", "high-priority"],
    });
    expect(result).toMatchObject({
      objectAnnotations: [
        {
          kind: "object",
          objectType: "task",
          key: "getsentry/junior#660",
          title: "Typed issue",
          url: "https://github.com/getsentry/junior/issues/660",
        },
      ],
    });
  });

  it("accumulates requester attribution instead of overwriting prior requesters", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const ctx = githubToolsContext({
      actor: {
        fullName: "Jane Doe",
        platform: "slack",
        teamId: "T1",
        userId: "U2",
      },
      conversationId: "slack:C123:1712345.0002",
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia @dcramer, **David Cramer**.\n<!-- junior-request-attribution:end -->",
        labels: ["bug"],
      },
      { toolCallId: "call-create-issue-accumulate" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia @dcramer, **David Cramer**, **Jane Doe**.\n<!-- junior-request-attribution:end -->",
    });
  });

  it("does not duplicate a requester already present in the attribution block", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const ctx = githubToolsContext({
      actor: {
        fullName: "David Cramer",
        platform: "slack",
        teamId: "T1",
        userId: "U1",
      },
      conversationId: "slack:C123:1712345.0003",
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia **David Cramer**.\n<!-- junior-request-attribution:end -->",
        labels: ["bug"],
      },
      { toolCallId: "call-create-issue-dedupe" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia **David Cramer**.\n<!-- junior-request-attribution:end -->",
    });
  });

  it("keeps a comma-containing display name intact when accumulating", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const ctx = githubToolsContext({
      actor: {
        fullName: "Jane Doe",
        platform: "slack",
        teamId: "T1",
        userId: "U2",
      },
      conversationId: "slack:C123:1712345.0004",
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia **Cramer, David**.\n<!-- junior-request-attribution:end -->",
        labels: ["bug"],
      },
      { toolCallId: "call-create-issue-comma-name" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia **Cramer, David**, **Jane Doe**.\n<!-- junior-request-attribution:end -->",
    });
  });

  it("attributes automation writes to the Automation run", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const subscribe = vi.fn(async ({ events }) => ({
      events,
      id: "subscription-1",
    }));
    const ctx = githubToolsContext({
      actor: { platform: "system", name: "junior" },
      conversationId: "agent-dispatch:dispatch_1",
      source: {
        kind: "event_automation",
        automationId: "evt_1",
        automationRunId: "dispatch_1",
      },
      subscribe,
      workOwner: {
        kind: "system",
        name: "automation",
        id: "evt_1",
        runId: "dispatch_1",
        url: "https://junior.example.com/automations/evt_1",
      },
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: "Issue body",
        labels: ["bug"],
      },
      { toolCallId: "call-create-issue-automation" },
    );

    // No person started the run, so the issue gets no Watch, and no one
    // could answer an Inbox item about implementing it.
    expect(subscribe).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("subscription");
    expect(result).not.toHaveProperty("note");
    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: "Issue body\n\n<!-- junior-request-attribution:start -->\nvia [automation `evt_1`](https://junior.example.com/automations/evt_1) · Run ID `dispatch_1`.\n<!-- junior-request-attribution:end -->",
    });

    // An Automation run needs no person to open a pull request.
    const createPullRequest = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );
    await createPullRequest?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "automation/fix",
        base: "main",
        body: "PR body",
      },
      { toolCallId: "call-create-pull-request-automation" },
    );
    const pullRequest = ctx
      .egressRequests()
      .find(
        (entry: { operation: string }) =>
          entry.operation === "github.pull.create",
      );
    await expect(pullRequest?.request.json()).resolves.toMatchObject({
      body: expect.stringContaining(
        "PR body\n\n<!-- junior-request-attribution:start -->\nvia [automation `evt_1`](https://junior.example.com/automations/evt_1) · Run ID `dispatch_1`.\n<!-- junior-request-attribution:end -->",
      ),
    });
  });

  it("adds dashboard and Sentry session links to issue footers when configured", async () => {
    process.env["SENTRY_DSN"] = "https://public@o450000.ingest.sentry.io/12345";
    process.env["SENTRY_ORG_SLUG"] = "acme";
    const ctx = githubToolsContext({
      conversationId: "slack:C123:1712345.0001",
      threadLink: "https://junior.example.com/conversations/session",
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
      },
      { toolCallId: "call-create-issue-with-session-link" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: `<!-- junior-session-footer:start -->
<!-- junior-conversation-id:slack%3AC123%3A1712345.0001 -->

--

[View Session](https://junior.example.com/conversations/session) [[Sentry]](https://acme.sentry.io/explore/conversations/slack%3AC123%3A1712345.0001/?project=12345)

<!-- junior-session-footer:end -->`,
    });
  });

  it("replaces an existing Junior issue footer before creating issues", async () => {
    const ctx = githubToolsContext({
      conversationId: "local:test:new-conversation",
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed issue",
        body: `Issue body

<!-- junior-session-footer:start -->

---
Created by Junior.
Conversation: \`local:test:old-conversation\`

<!-- junior-session-footer:end -->`,
      },
      { toolCallId: "call-replace-footer" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: "Issue body",
    });
  });

  it("returns the stored issue result when a createIssue tool call is retried", async () => {
    const ctx = githubToolsContext({
      egressFetch: async () =>
        Response.json({
          number: 660,
          html_url: "https://github.com/getsentry/junior/issues/660",
          body: "Issue summary\n\n<!-- junior-session-footer:start -->\nFooter\n<!-- junior-session-footer:end -->",
        }),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };
    const expected = {
      target: "createIssue",
      number: 660,
      url: "https://github.com/getsentry/junior/issues/660",
      objectAnnotations: [
        { key: "getsentry/junior#660", title: "Typed issue" },
      ],
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-idempotent-create" }),
    ).resolves.toMatchObject(expected);
    await expect(
      tool?.execute?.(
        {
          ...input,
          repo: "getsentry/other",
          title: "Different issue",
        },
        { toolCallId: "call-idempotent-create" },
      ),
    ).resolves.toMatchObject(expected);

    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("returns the created issue when the Watch cannot be created", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const subscribe = vi.fn(async () => {
      // Injected fault: the Watch store is down after GitHub created the issue.
      throw new Error("subscription store unavailable");
    });
    const ctx = githubToolsContext({
      actor: { platform: "local", userId: "local-user" },
      subscribe,
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      { repo: "getsentry/junior", title: "Typed issue" },
      { toolCallId: "call-create-issue-subscribe-fail" },
    );
    expect(result).toMatchObject({
      number: 660,
      url: "https://github.com/getsentry/junior/issues/660",
      subscribable: {
        suggested_events: expect.arrayContaining(["issue.comment.created"]),
      },
    });
    expect(result).not.toHaveProperty("subscription");
    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("refuses to duplicate issue creation after an uncertain pending attempt", async () => {
    const ctx = githubToolsContext();
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    ctx.setState("createIssue:local:test:github-tool:call-pending-create", {
      status: "pending",
      createdAtMs: Date.now(),
    });

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed issue",
        },
        { toolCallId: "call-pending-create" },
      ),
    ).rejects.toThrow("refusing to create a duplicate issue");

    expect(ctx.egressRequests()).toHaveLength(0);
  });

  it("keeps pending idempotency state when GitHub response handling fails", async () => {
    const ctx = githubToolsContext({
      egressFetch: async () => new Response("created", { status: 201 }),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-lost-response" }),
    ).rejects.toThrow("invalid response");
    await expect(
      tool?.execute?.(input, { toolCallId: "call-lost-response" }),
    ).rejects.toThrow("refusing to create a duplicate issue");

    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("clears pending idempotency state after definitive GitHub rejection", async () => {
    let attempts = 0;
    const ctx = githubToolsContext({
      egressFetch: async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response(JSON.stringify({ message: "Invalid title" }), {
            status: 422,
          });
        }
        return new Response(
          JSON.stringify({
            number: 660,
            html_url: "https://github.com/getsentry/junior/issues/660",
          }),
          { status: 201 },
        );
      },
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-definitive-rejection" }),
    ).rejects.toThrow("HTTP 422");
    await expect(
      tool?.execute?.(input, { toolCallId: "call-definitive-rejection" }),
    ).resolves.toMatchObject({
      target: "createIssue",
      number: 660,
      url: "https://github.com/getsentry/junior/issues/660",
    });

    expect(ctx.egressRequests()).toHaveLength(2);
  });

  it("clears pending idempotency state after GitHub authorization pauses", async () => {
    let attempts = 0;
    const ctx = githubToolsContext({
      egressFetch: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new EgressAuthRequired("GitHub authorization required.", {
            authorization: {
              provider: "github",
              scope: "repo",
              type: "oauth",
            },
          });
        }
        return new Response(
          JSON.stringify({
            number: 660,
            html_url: "https://github.com/getsentry/junior/issues/660",
          }),
          { status: 201 },
        );
      },
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-auth-required" }),
    ).rejects.toThrow("GitHub authorization required");
    await expect(
      tool?.execute?.(input, { toolCallId: "call-auth-required" }),
    ).resolves.toMatchObject({
      target: "createIssue",
      number: 660,
      url: "https://github.com/getsentry/junior/issues/660",
    });

    expect(ctx.egressRequests()).toHaveLength(2);
  });

  it("keeps pending idempotency state after ambiguous GitHub server failure", async () => {
    const ctx = githubToolsContext({
      egressFetch: async () =>
        new Response(JSON.stringify({ message: "Server error" }), {
          status: 500,
        }),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-server-error" }),
    ).rejects.toThrow("HTTP 500");
    await expect(
      tool?.execute?.(input, { toolCallId: "call-server-error" }),
    ).rejects.toThrow("refusing to create a duplicate issue");

    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("keeps pending idempotency state after ambiguous GitHub throttling", async () => {
    const ctx = githubToolsContext({
      egressFetch: async () =>
        new Response(JSON.stringify({ message: "Rate limited" }), {
          status: 403,
        }),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );
    const input = {
      repo: "getsentry/junior",
      title: "Typed issue",
    };

    await expect(
      tool?.execute?.(input, { toolCallId: "call-rate-limited" }),
    ).rejects.toThrow("HTTP 403");
    await expect(
      tool?.execute?.(input, { toolCallId: "call-rate-limited" }),
    ).rejects.toThrow("refusing to create a duplicate issue");

    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("fail-closes retries when completed storage fails after creation", async () => {
    let setCalls = 0;
    const ctx = githubToolsContext({
      stateSet: () => {
        setCalls += 1;
        if (setCalls === 2) {
          throw new Error("state unavailable");
        }
      },
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createIssue"],
      ctx as any,
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed issue",
        },
        { toolCallId: "call-completed-storage-fails" },
      ),
    ).rejects.toThrow(
      "GitHub issue was created, but the runtime could not persist the completed issue state.",
    );
    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed issue",
        },
        { toolCallId: "call-completed-storage-fails" },
      ),
    ).rejects.toThrow("refusing to create a duplicate issue");

    expect(ctx.egressRequests()).toHaveLength(1);
  });

  it("creates pull requests with deterministic requester attribution", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const ctx = githubToolsContext({
      actor: {
        fullName: "David Cramer",
        platform: "slack",
        teamId: "T1",
        userId: "U1",
      },
      conversationId: "slack:C123:1712345.0001",
      egressFetch: async () =>
        new Response(
          JSON.stringify({
            number: 691,
            html_url: "https://github.com/getsentry/junior/pull/691",
          }),
          { status: 201 },
        ),
    });
    // With the default Watch off, every pull request event stays suggested.
    const plugin = githubPlugin({
      pullRequestEvents: { subscribeAfterCreate: false },
    });
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "dcramer/gh-660-pr-create",
        base: "main",
        body: "PR body",
        draft: true,
      },
      { toolCallId: "call-create-pull-request" },
    );
    expect(result).not.toHaveProperty("subscription");
    expect(result).toMatchObject({
      objectAnnotations: [
        {
          kind: "object",
          objectType: "code_change",
          key: "getsentry/junior#691",
          title: "Typed PR",
          url: "https://github.com/getsentry/junior/pull/691",
        },
      ],
      number: 691,
      subscribable: {
        label: "GitHub PR getsentry/junior#691",
        namespace: "github",
        identifier: "getsentry/junior#691",
        suggested_events: [
          "pull_request.checks.failed",
          "pull_request.comment.created",
          "pull_request.ready_for_review",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
          "pull_request.merge_conflict",
        ],
        supported_events: [
          "pull_request.checks.completed",
          "pull_request.checks.failed",
          "pull_request.checks.passed",
          "pull_request.checks.recovered",
          "pull_request.comment.created",
          "pull_request.opened",
          "pull_request.reopened",
          "pull_request.ready_for_review",
          "pull_request.converted_to_draft",
          "pull_request.synchronized",
          "pull_request.review_requested",
          "pull_request.review.approved",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
          "pull_request.merge_conflict",
          "pull_request.merge_conflict.resolved",
        ],
        type: "pull_request",
      },
      url: "https://github.com/getsentry/junior/pull/691",
    });

    expect(ctx.egressRequests()).toHaveLength(1);
    const request = ctx.egressRequests()[0];
    expect(request).toMatchObject({
      provider: "github",
      operation: "github.pull.create",
    });
    expect(request?.request.method).toBe("POST");
    expect(request?.request.url).toBe(
      "https://api.github.com/repos/getsentry/junior/pulls",
    );
    expect(
      Object.fromEntries(request?.request.headers.entries() ?? []),
    ).toEqual(
      expect.objectContaining({
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      }),
    );
    await expect(request?.request.json()).resolves.toEqual({
      title: "Typed PR",
      head: "dcramer/gh-660-pr-create",
      base: "main",
      body: "PR body\n\n<!-- junior-request-attribution:start -->\nvia **David Cramer**.\n<!-- junior-request-attribution:end -->",
      draft: true,
    });
  });

  it("publishes a sandbox image in the pull request body", async () => {
    const published: Uint8Array[] = [];
    const ctx = {
      ...githubToolsContext({
        actor: {
          fullName: "David Cramer",
          platform: "slack",
          teamId: "T1",
          userId: "U1",
        },
        egressFetch: async () =>
          new Response(
            JSON.stringify({
              number: 692,
              html_url: "https://github.com/getsentry/junior/pull/692",
            }),
            { status: 201 },
          ),
      }),
      publicImages: {
        async publishImage({ body }: { body: Uint8Array }) {
          published.push(body);
          return { url: "https://junior.test/public/files/shot.png" };
        },
        async unpublishImage() {},
      },
      sandbox: {
        readFile: async (path: string) =>
          path === "/tmp/shot.png" ? new Uint8Array([1]) : null,
      },
    };
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
        body: "![shot](/tmp/shot.png)",
      },
      { toolCallId: "call-create-pull-request-image" },
    );

    expect(published).toEqual([new Uint8Array([1])]);
    const request = ctx.egressRequests()[0]?.request;
    await expect(request?.json()).resolves.toMatchObject({
      body: expect.stringMatching(
        /^!\[shot\]\(https:\/\/junior\.test\/public\/files\/shot\.png\)/,
      ),
    });
  });

  it("records a new pull request for this Conversation, so its upkeep counts before the webhook", async () => {
    const conversationId = "slack:C123:1712345.0771";
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      conversationId,
      egressFetch: async () =>
        new Response(
          JSON.stringify({
            base: {
              ref: "main",
              repo: { full_name: "getsentry/junior", id: 4242 },
            },
            head: { ref: "feat/typed-pr" },
            created_at: "2026-02-01T10:00:00Z",
            html_url: "https://github.com/getsentry/junior/pull/7701",
            id: 77001,
            number: 7701,
            title: "Typed PR",
            updated_at: "2026-02-01T10:00:00Z",
            user: { login: "junior[bot]", type: "Bot" },
          }),
          { status: 201 },
        ),
    });
    const plugin = githubPlugin({
      pullRequestEvents: { subscribeAfterCreate: false },
    });
    const tools = plugin.hooks?.tools?.();

    await bindPluginTool(tools?.["createPullRequest"], ctx as any)?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feat/typed-pr",
        base: "main",
        body: "PR body",
      },
      { toolCallId: "call-create-recorded-pull-request" },
    );

    // Core matches a call's code change against these records.
    await expect(
      dbFixture.codeIndex.codeChanges.list({
        threadIds: [conversationId],
        repository: { name: "getsentry/junior", numbers: [7701] },
      }),
    ).resolves.toHaveLength(1);
  });

  it("tells the agent about related work in the repository of the pull request", async () => {
    const related: RelatedWorkThread = {
      code_changes: [
        {
          ref: "getsentry/related-work#9001",
          title: "fix(tests): Update the redirectToProject spec",
          url: "https://github.com/getsentry/related-work/pull/9001",
        },
      ],
      conversation_id: "agent:related-thread",
      participants: "Bob Example",
      status: "working",
      title: "Fix the redirectToProject spec",
      updated_at: "2026-02-01T10:00:00.000Z",
    };
    const searches: { query: string; repository?: string }[] = [];
    const created: string[] = [];
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      findRelated: (search) => {
        searches.push(search);
        return [related];
      },
      egressFetch: async ({ request }) => {
        created.push(new URL(request.url).pathname);
        return Response.json(
          {
            html_url: "https://github.com/getsentry/related-work/pull/9002",
            number: 9002,
          },
          { status: 201 },
        );
      },
    });

    const result = await bindPluginTool(
      githubPlugin({
        pullRequestEvents: { subscribeAfterCreate: false },
      }).hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    )?.execute?.(
      {
        repo: "getsentry/related-work",
        title: "Fix the spec",
        body: "Updates the redirectToProject spec.",
        head: "fix/spec",
        base: "main",
      },
      { toolCallId: "call-create-related" },
    );

    // Related work can be different work, so the pull request still opens.
    expect(created).toEqual(["/repos/getsentry/related-work/pulls"]);
    expect(searches).toEqual([
      {
        query: "Fix the spec\nUpdates the redirectToProject spec.",
        repository: "getsentry/related-work",
      },
    ]);
    expect(result).toMatchObject({
      related_work: { conversations: [related] },
    });
  });

  it("returns the created pull request when the related work lookup fails", async () => {
    const created: string[] = [];
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      findRelated: () => {
        throw new Error("search failed");
      },
      egressFetch: async ({ request }) => {
        created.push(new URL(request.url).pathname);
        return Response.json(
          {
            html_url: "https://github.com/getsentry/lookup-fails/pull/9201",
            number: 9201,
          },
          { status: 201 },
        );
      },
    });

    const result = await bindPluginTool(
      githubPlugin({
        pullRequestEvents: { subscribeAfterCreate: false },
      }).hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    )?.execute?.(
      {
        repo: "getsentry/lookup-fails",
        title: "Fix",
        head: "fix/x",
        base: "main",
      },
      { toolCallId: "call-create-lookup-fails" },
    );

    expect(result).toMatchObject({ number: 9201 });
    expect(result).not.toHaveProperty("related_work");
  });

  it("subscribes configured events after creating a pull request", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    // Like core, the result lists only the events that start a Turn.
    const subscribe = vi.fn(async ({ events, quietEvents }) => ({
      events: events.filter(
        (eventType: string) => !quietEvents?.includes(eventType),
      ),
      id: "subscription-1",
    }));
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      subscribe,
    });
    const tool = bindPluginTool(
      githubPlugin({
        pullRequestEvents: {
          subscribeAfterCreate: {
            events: [
              "pull_request.checks.failed",
              "pull_request.review.changes_requested",
              "pull_request.merged",
            ],
            intent: "Report failed checks, requested changes, and merges.",
          },
        },
      }).hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
        draft: false,
      },
      { toolCallId: "call-create-pull-request-subscribe" },
    );
    expect(result).toMatchObject({
      subscribable: {
        suggested_events: expect.not.arrayContaining([
          "pull_request.checks.failed",
          "pull_request.review.changes_requested",
          "pull_request.merged",
        ]),
      },
      subscription: {
        events: [
          "pull_request.checks.failed",
          "pull_request.review.changes_requested",
          "pull_request.merged",
          "pull_request.merge_conflict",
        ],
        id: "subscription-1",
      },
    });
    // A Quiet Event stays suggested, so the agent can still watch it when a
    // person asks to hear about it.
    expect(result.subscribable.suggested_events).toContain(
      "pull_request.closed_unmerged",
    );
    // Merge conflicts always reach the Watch, so Junior keeps its pull
    // request ready to merge. An approval and a close arrive as Quiet
    // Events, so later Turns know them. A merge starts a Turn.
    expect(subscribe).toHaveBeenCalledWith({
      events: [
        "pull_request.checks.failed",
        "pull_request.review.changes_requested",
        "pull_request.merged",
        "pull_request.merge_conflict",
        "pull_request.review.approved",
        "pull_request.closed_unmerged",
      ],
      guidance: {
        "pull_request.merged": expect.stringContaining("continue it now"),
      },
      intent: "Report failed checks, requested changes, and merges.",
      quietEvents: [
        "pull_request.review.approved",
        "pull_request.closed_unmerged",
      ],
      resource: expect.objectContaining({
        identifier: "getsentry/junior#660",
        type: "pull_request",
      }),
    });
  });

  it("gives the Watch of a draft no passing checks or approval Turns", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const subscribe = vi.fn(async ({ events }) => ({
      events,
      id: "subscription-1",
    }));
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      subscribe,
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
        draft: true,
      },
      { toolCallId: "call-create-draft-pull-request-watch" },
    );
    // Code marks Junior's draft ready, so passing checks and the
    // requester's approval start no Turn. Later Turns learn quietly that
    // it became ready.
    expect(subscribe).toHaveBeenCalledTimes(1);
    const watch = subscribe.mock.calls[0]?.[0];
    expect(watch).toMatchObject({
      quietEvents: [
        "pull_request.review.approved",
        "pull_request.closed_unmerged",
        "pull_request.ready_for_review",
      ],
      guidance: {
        "pull_request.merged": expect.stringContaining("continue it now"),
      },
    });
    expect(watch?.events).not.toContain("pull_request.checks.completed");
  });

  it("subscribes the default maintenance Watch when the app configures none", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const subscribe = vi.fn(async ({ events }) => ({
      events,
      id: "subscription-1",
    }));
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      subscribe,
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
        draft: false,
      },
      { toolCallId: "call-create-pull-request-default-watch" },
    );
    // An approval and a close, which GitHub already announces, do not wake
    // the Watch. A merge does, so the rest of the request can go on.
    expect(subscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        events: [
          "pull_request.checks.failed",
          "pull_request.comment.created",
          "pull_request.review.changes_requested",
          "pull_request.review.commented",
          "pull_request.review_comment.created",
          "pull_request.merge_conflict",
          "pull_request.merged",
          "pull_request.review.approved",
          "pull_request.closed_unmerged",
        ],
        quietEvents: [
          "pull_request.review.approved",
          "pull_request.closed_unmerged",
        ],
        guidance: {
          "pull_request.merged": expect.stringContaining("continue it now"),
        },
        intent: expect.stringContaining(
          "Reply on GitHub to review comments and questions",
        ),
      }),
    );
  });

  it("returns the created pull request when subscribe-after-create fails", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const warn = vi.fn();
    const subscribe = vi.fn(async () => {
      throw new Error("subscription store unavailable");
    });
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      subscribe,
    });
    ctx.log = { ...ctx.log, warn };
    const tool = bindPluginTool(
      githubPlugin({
        pullRequestEvents: {
          subscribeAfterCreate: {
            events: ["pull_request.checks.failed"],
            intent: "Report failed checks.",
          },
        },
      }).hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    const result = await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
      },
      { toolCallId: "call-create-pull-request-subscribe-fail" },
    );
    expect(result).toMatchObject({
      number: 660,
      url: "https://github.com/getsentry/junior/issues/660",
      subscribable: {
        suggested_events: expect.arrayContaining([
          "pull_request.checks.failed",
        ]),
      },
    });
    expect(result).not.toHaveProperty("subscription");
    expect(subscribe).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "github.pull_request.subscribe_after_create.failed",
      expect.objectContaining({
        error: "subscription store unavailable",
        number: 660,
        repo: "getsentry/junior",
      }),
    );
  });

  const linkedRequester = {
    identity: {
      displayName: "Slack Profile Name",
      handle: "david",
      id: "identity-1",
      provider: "slack",
      providerSubjectId: "U039RR91S",
      providerTenantId: "T1",
    },
    user: {
      displayName: "David Cramer",
      email: "david@example.com",
      id: "user-1",
      identities: [
        {
          id: "github-identity",
          provider: "github",
          providerSubjectId: "1473041",
          handle: "dcramer_sentry",
        },
      ],
    },
  };

  // A system Turn, such as a Watch Event or a parent agent's message, does
  // its root's work, so the root Actor is the requester.
  it.each([
    {
      name: "the person who runs the Turn",
      actor: { platform: "slack", teamId: "T1", userId: "U039RR91S" },
      resolveActor: async () => linkedRequester,
    },
    {
      name: "the root Actor of a system Turn",
      actor: { platform: "system", name: "event" },
      workOwner: { kind: "person" as const, ...linkedRequester },
    },
  ])(
    "assigns pull requests to $name and mentions them in attribution",
    async (requester) => {
      process.env["GITHUB_APP_ID"] = "123";
      process.env["GITHUB_INSTALLATION_ID"] = "456";
      process.env["GITHUB_APP_PRIVATE_KEY"] = generateKeyPairSync("rsa", {
        modulusLength: 2048,
      })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString();
      mockGitHubInstallationApi();
      mswServer.use(
        http.get("https://api.github.com/repos/getsentry/junior", () =>
          HttpResponse.json({ default_branch: "trunk" }),
        ),
      );
      const ctx = githubToolsContext({
        ...requester,
        egressFetch: async ({ operation }) =>
          operation === "github.pull.assign"
            ? Response.json({ assignees: [{ login: "dcramer_sentry" }] })
            : new Response(
                JSON.stringify({
                  number: 692,
                  html_url: "https://github.com/getsentry/junior/pull/692",
                }),
                { status: 201 },
              ),
      });
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      await tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          body: "PR body",
        },
        { toolCallId: "call-create-identity-pull-request" },
      );

      // With no draft or base, the tool opens a draft on the default branch.
      // A draft gets no review request until it is ready for review.
      expect(ctx.egressRequests()).toHaveLength(2);
      const assignment = ctx.egressRequests()[1];
      expect(assignment).toMatchObject({
        provider: "github",
        operation: "github.pull.assign",
      });
      expect(assignment.request.method).toBe("POST");
      expect(assignment.request.url).toBe(
        "https://api.github.com/repos/getsentry/junior/issues/692/assignees",
      );
      await expect(assignment.request.json()).resolves.toEqual({
        assignees: ["dcramer_sentry"],
      });
      const request = ctx.egressRequests()[0];
      await expect(request?.request.json()).resolves.toMatchObject({
        base: "trunk",
        body: "PR body\n\n<!-- junior-request-attribution:start -->\nvia @dcramer_sentry.\n<!-- junior-request-attribution:end -->",
        draft: true,
      });
    },
  );

  it.each([
    {
      name: "asks the named reviewers and keeps the requester as the assignee",
      named: { reviewers: ["@octocat", "jane"] },
      assignees: ["dcramer"],
      reviewers: ["octocat", "jane"],
    },
    {
      name: "assigns the named assignees and keeps the requester as the reviewer",
      named: { assignees: ["@octocat", "jane"] },
      assignees: ["octocat", "jane"],
      reviewers: ["dcramer"],
    },
    {
      name: "assigns the linked GitHub login of a person named by email",
      named: { assignees: ["jane@example.com"] },
      assignees: ["jane-gh"],
      reviewers: ["dcramer"],
    },
  ])("$name", async ({ named, assignees, reviewers }) => {
    const ctx = githubToolsContext({
      actor: { platform: "slack", teamId: "T1", userId: "U1" },
      findLinkedHandle: async (query, provider) =>
        query === "jane@example.com" && provider === "github"
          ? { status: "found", handle: "jane-gh" }
          : { status: "not_found" },
      resolveActor: async () => ({
        identity: {
          id: "slack-id",
          provider: "slack",
          providerSubjectId: "U1",
        },
        user: {
          id: "user-1",
          identities: [
            {
              id: "github-id",
              provider: "github",
              providerSubjectId: "1473041",
              handle: "dcramer",
            },
          ],
        },
      }),
      egressFetch: async ({ operation }) =>
        operation === "github.pull.create"
          ? Response.json(
              {
                number: 693,
                html_url: "https://github.com/getsentry/junior/pull/693",
              },
              { status: 201 },
            )
          : Response.json({}),
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "feature",
        base: "main",
        draft: false,
        ...named,
      },
      { toolCallId: "call-create-pull-request-reviewers" },
    );

    expect(ctx.egressRequests().map(({ operation }) => operation)).toEqual([
      "github.pull.create",
      "github.pull.assign",
      "github.pull.request_reviewers",
    ]);
    await expect(ctx.egressRequests()[1].request.json()).resolves.toEqual({
      assignees,
    });
    const reviewRequest = ctx.egressRequests()[2].request;
    expect(reviewRequest.url).toBe(
      "https://api.github.com/repos/getsentry/junior/pulls/693/requested_reviewers",
    );
    await expect(reviewRequest.json()).resolves.toEqual({
      reviewers,
    });
  });

  it.each([
    { role: "reviewer", named: { reviewers: ["not a login"] } },
    { role: "assignee", named: { assignees: ["not a login"] } },
  ])(
    "rejects an invalid $role before it opens the pull request",
    async ({ role, named }) => {
      const ctx = githubToolsContext();
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      await expect(
        tool?.execute?.(
          {
            repo: "getsentry/junior",
            title: "Typed PR",
            head: "feature",
            base: "main",
            ...named,
          },
          { toolCallId: `call-create-pull-request-bad-${role}` },
        ),
      ).rejects.toThrow(
        `No person matches ${role} not a login. Pass a GitHub login.`,
      );
      expect(ctx.egressRequests()).toEqual([]);
    },
  );

  it("looks up a Slack mention before it rewrites Slack text", async () => {
    const lookups: string[] = [];
    const ctx = githubToolsContext({
      findLinkedHandle: async (query) => {
        lookups.push(query);
        return { status: "unlinked" };
      },
      // An unlinked person's mention becomes their name, which is also a
      // valid GitHub login.
      replaceSlackMentions: async <T>(value: T) =>
        JSON.parse(JSON.stringify(value).replaceAll("<@U2>", "jane")) as T,
    });
    const tool = githubPlugin().hooks?.tools?.()?.["createPullRequest"];

    await expect(
      bindPluginTool(tool, ctx as any)?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "feature",
          base: "main",
          assignees: ["<@U2>"],
        },
        { toolCallId: "call-create-pull-request-mention" },
      ),
    ).rejects.toThrow("assignee <@U2> has no linked GitHub account.");
    expect(lookups).toEqual(["<@U2>"]);
    expect(ctx.egressRequests()).toEqual([]);
  });

  it.each([
    {
      status: "unlinked" as const,
      error:
        "reviewer jane@example.com has no linked GitHub account. Pass their GitHub login.",
    },
    {
      status: "ambiguous" as const,
      error:
        "More than one person matches reviewer jane@example.com. Name one person.",
    },
  ])(
    "rejects a $status person before it opens the pull request",
    async ({ status, error }) => {
      const ctx = githubToolsContext({
        findLinkedHandle: async () => ({ status }),
      });
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      await expect(
        tool?.execute?.(
          {
            repo: "getsentry/junior",
            title: "Typed PR",
            head: "feature",
            base: "main",
            reviewers: ["jane@example.com"],
          },
          { toolCallId: `call-create-pull-request-${status}-reviewer` },
        ),
      ).rejects.toThrow(error);
      expect(ctx.egressRequests()).toEqual([]);
    },
  );

  it.each([
    {
      name: "creates a stack with the pull request below",
      stacks: [],
      write: {
        operation: "github.stack.create",
        url: "https://api.github.com/repos/getsentry/junior/stacks",
        pullRequests: [700, 701],
      },
      stack: [700, 701],
    },
    {
      name: "adds to the stack whose top is the pull request below",
      stacks: [
        { number: 9, pull_requests: [{ number: 699 }, { number: 700 }] },
      ],
      write: {
        operation: "github.stack.add",
        url: "https://api.github.com/repos/getsentry/junior/stacks/9/add",
        pullRequests: [701],
      },
      stack: [699, 700, 701],
    },
  ])(
    "links a pull request based on another pull request branch: $name",
    async ({ stack, stacks, write }) => {
      const repo = { default_branch: "main", full_name: "getsentry/junior" };
      const ctx = githubToolsContext({
        actor: PULL_REQUEST_REQUESTER,
        egressFetch: async ({ operation, request }) => {
          if (operation === "github.pull.create") {
            return Response.json(
              {
                number: 701,
                html_url: "https://github.com/getsentry/junior/pull/701",
                head: { ref: "feat/top", repo },
                base: { ref: "feat/bottom", repo },
              },
              { status: 201 },
            );
          }
          if (operation === "github.pull.list") {
            // An open sync pull request from main must not join the stack.
            const head = new URL(request.url).searchParams.get("head");
            if (head === "getsentry:main") {
              return Response.json([
                { number: 600, base: { ref: "feat/long-lived" } },
              ]);
            }
            return Response.json(
              head === "getsentry:feat/bottom"
                ? [{ number: 700, base: { ref: "main" } }]
                : [],
            );
          }
          if (operation === "github.stack.read") return Response.json(stacks);
          return Response.json({
            number: 9,
            pull_requests: stack.map((number) => ({ number })),
          });
        },
      });
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      await expect(
        tool?.execute?.(
          {
            repo: "getsentry/junior",
            title: "Top of the stack",
            head: "feat/top",
            base: "feat/bottom",
          },
          { toolCallId: "call-create-stacked-pull-request" },
        ),
      ).resolves.toMatchObject({
        number: 701,
        stack: { number: 9, pull_requests: stack },
      });
      const stackWrite = ctx.egressRequests().at(-1)!;
      expect(stackWrite).toMatchObject({ operation: write.operation });
      expect(stackWrite.request.method).toBe("POST");
      expect(stackWrite.request.url).toBe(write.url);
      await expect(stackWrite.request.json()).resolves.toEqual({
        pull_requests: write.pullRequests,
      });
    },
  );

  it.each([
    { name: "a sync from the trunk", head: "main", bottomBase: "main" },
    { name: "base branches that loop", head: "feat/a", bottomBase: "feat/a" },
  ])(
    "does not stack a pull request on a loop of base branches: $name",
    async ({ head, bottomBase }) => {
      const repo = { default_branch: "main", full_name: "getsentry/junior" };
      const ctx = githubToolsContext({
        actor: PULL_REQUEST_REQUESTER,
        egressFetch: async ({ operation, request }) => {
          if (operation === "github.pull.create") {
            return Response.json(
              {
                number: 701,
                html_url: "https://github.com/getsentry/junior/pull/701",
                head: { ref: head, repo },
                base: { ref: "feat/long-lived", repo },
              },
              { status: 201 },
            );
          }
          if (operation === "github.pull.list") {
            // Pull request 700 merges feat/long-lived into the head of 701.
            const branch = new URL(request.url).searchParams.get("head");
            if (branch === "getsentry:feat/long-lived") {
              return Response.json([
                { number: 700, base: { ref: bottomBase } },
              ]);
            }
            return Response.json(
              branch === `getsentry:${head}`
                ? [{ number: 701, base: { ref: "feat/long-lived" } }]
                : [],
            );
          }
          if (operation === "github.stack.read") return Response.json([]);
          return Response.json({ number: 9, pull_requests: [] });
        },
      });
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      const result = await tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Update long-lived branch",
          head,
          base: "feat/long-lived",
        },
        { toolCallId: "call-create-looped-pull-request" },
      );

      expect(result).toMatchObject({ number: 701 });
      expect(result).not.toHaveProperty("stack");
      expect(
        ctx
          .egressRequests()
          .filter(({ request }) => request.method === "POST")
          .map(({ operation }) => operation),
      ).not.toContainEqual(expect.stringMatching(/^github\.stack\./));
    },
  );

  it.each([
    {
      name: "a person whose name does not resolve",
      actor: {
        fullName: "U039RR91S",
        platform: "slack",
        teamId: "T1",
        userId: "U039RR91S",
        userName: "U039RR91S",
      },
      error:
        "Cannot open a pull request: the person who asked for it has no linked GitHub account or name to attribute it to. Do not retry. Ask them to link their GitHub account",
    },
    {
      name: "a watch event Turn",
      actor: { platform: "system", name: "event" },
      source: {
        kind: "event" as const,
        eventKey: "check_run:1",
        eventType: "pull_request.checks.failed",
        identifier: "getsentry/junior#660",
        namespace: "github",
      },
      error: NO_REQUESTER_ERROR,
    },
    {
      name: "a child agent of a system root",
      actor: { platform: "system", name: "event" },
      source: { kind: "agent_invocation" as const },
      error: NO_REQUESTER_ERROR,
    },
  ])(
    "rejects a pull request with no requester from $name",
    async ({ actor, error, source }) => {
      const state = new Map<string, unknown>();
      const ctx = githubToolsContext({
        actor,
        resolveActor: async () => ({
          identity: {
            id: "identity-1",
            provider: "slack",
            providerSubjectId: "U039RR91S",
            providerTenantId: "T1",
          },
        }),
        ...(source ? { source } : undefined),
        stateSet: ({ key, value }) => {
          state.set(key, value);
        },
      });
      const tool = bindPluginTool(
        githubPlugin().hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );

      await expect(
        tool?.execute?.(
          {
            repo: "getsentry/junior",
            title: "Typed PR",
            head: "dcramer/gh-660-pr-create",
            base: "main",
            body: "PR body",
          },
          { toolCallId: "call-create-unattributed-pull-request" },
        ),
      ).rejects.toThrow(error);
      expect(ctx.egressRequests()).toEqual([]);
      expect(state.size).toBe(0);
    },
  );

  it("returns the created pull request when requester lookup fails", async () => {
    const ctx = githubToolsContext({
      actor: {
        fullName: "David Cramer",
        platform: "slack",
        teamId: "T1",
        userId: "U039RR91S",
        userName: "david",
      },
      resolveActor: async () => {
        throw new Error("identity storage unavailable");
      },
    });
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          base: "main",
          body: "PR body",
          draft: true,
        },
        { toolCallId: "call-create-identity-lookup-failed" },
      ),
    ).resolves.toMatchObject({ number: 660 });

    expect(ctx.egressRequests()).toHaveLength(1);
    await expect(ctx.egressRequests()[0].request.json()).resolves.toMatchObject(
      {
        body: "PR body\n\n<!-- junior-request-attribution:start -->\nvia **David Cramer**.\n<!-- junior-request-attribution:end -->",
      },
    );
  });

  // A failed lookup is not work that nobody asked for, so a system Turn gets
  // the lookup error instead of the do-not-retry refusal.
  it("fails a system Turn's pull request when work owner lookup fails", async () => {
    const ctx = {
      ...githubToolsContext({ actor: { platform: "system", name: "event" } }),
      resolveWorkOwner: async () => {
        throw new Error("identity storage unavailable");
      },
    };
    const tool = bindPluginTool(
      githubPlugin().hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          base: "main",
          body: "PR body",
        },
        { toolCallId: "call-create-work-owner-lookup-failed" },
      ),
    ).rejects.toThrow("identity storage unavailable");
    expect(ctx.egressRequests()).toEqual([]);
  });

  it("omits pull request subscription hints when GitHub webhooks are not configured", async () => {
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      egressFetch: async () =>
        new Response(
          JSON.stringify({
            number: 691,
            html_url: "https://github.com/getsentry/junior/pull/691",
          }),
          { status: 201 },
        ),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          base: "main",
        },
        { toolCallId: "call-create-pull-request-without-webhooks" },
      ),
    ).resolves.toMatchObject({
      target: "createPullRequest",
      number: 691,
      url: "https://github.com/getsentry/junior/pull/691",
    });
  });

  it("adds a Sentry session link to pull request footers when configured", async () => {
    process.env["SENTRY_DSN"] = "https://public@o450000.ingest.sentry.io/12345";
    process.env["SENTRY_ORG_SLUG"] = "acme";
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      conversationId: "slack:C123:1712345.0001",
      egressFetch: async () =>
        new Response(
          JSON.stringify({
            number: 691,
            html_url: "https://github.com/getsentry/junior/pull/691",
          }),
          { status: 201 },
        ),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await tool?.execute?.(
      {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "dcramer/gh-660-pr-create",
        base: "main",
        body: "PR body",
      },
      { toolCallId: "call-create-pull-request-with-session-link" },
    );

    const request = ctx.egressRequests()[0];
    await expect(request?.request.json()).resolves.toMatchObject({
      body: `PR body

<!-- junior-request-attribution:start -->
via **Pat Requester**.
<!-- junior-request-attribution:end -->

<!-- junior-session-footer:start -->
<!-- junior-conversation-id:slack%3AC123%3A1712345.0001 -->

--

[View Session in Sentry](https://acme.sentry.io/explore/conversations/slack%3AC123%3A1712345.0001/?project=12345)

<!-- junior-session-footer:end -->`,
    });
  });

  it.each(["rejected", "ignored", "network", "auth"])(
    "returns and replays the created pull request after %s assignment and review request",
    async (failure) => {
      process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
      let handle = "dcramer";
      const ctx = githubToolsContext({
        actor: { platform: "slack", teamId: "T1", userId: "U1" },
        resolveActor: async () => ({
          identity: {
            id: "slack-id",
            provider: "slack",
            providerSubjectId: "U1",
          },
          user: {
            id: "user-1",
            email: "david@example.com",
            identities: [
              {
                id: "github-id",
                provider: "github",
                providerSubjectId: "1473041",
                handle,
              },
            ],
          },
        }),
        egressFetch: async ({ operation }) => {
          if (
            operation === "github.pull.assign" ||
            operation === "github.pull.request_reviewers"
          ) {
            if (failure === "network") throw new Error("network unavailable");
            if (failure === "auth")
              throw new EgressAuthRequired("GitHub authorization required.", {
                authorization: {
                  provider: "github",
                  scope: "repo",
                  type: "oauth",
                },
              });
            return failure === "rejected"
              ? Response.json({ message: "Validation Failed" }, { status: 422 })
              : Response.json({ assignees: [] });
          }
          return new Response(
            JSON.stringify({
              body: "A".repeat(4001),
              user: { login: "alex" },
              head: { ref: "feature/cards" },
              base: { ref: "main" },
              number: 691,
              html_url: "https://github.com/getsentry/junior/pull/691",
            }),
            { status: 201 },
          );
        },
      });
      const plugin = githubPlugin();
      const tool = bindPluginTool(
        plugin.hooks?.tools?.()?.["createPullRequest"],
        ctx as any,
      );
      const input = {
        repo: "getsentry/junior",
        title: "Typed PR",
        head: "dcramer/gh-660-pr-create",
        base: "main",
        draft: false,
      };

      await expect(
        tool?.execute?.(input, { toolCallId: "call-idempotent-pr-create" }),
      ).resolves.toMatchObject({
        objectAnnotations: [{ key: "getsentry/junior#691", title: "Typed PR" }],
        number: 691,
        subscribable: {
          identifier: "getsentry/junior#691",
        },
        url: "https://github.com/getsentry/junior/pull/691",
      });
      // A replay must not try assignment or the review request again, even if
      // the requester changes.
      handle = "someone-else";
      await expect(
        tool?.execute?.(
          {
            ...input,
            repo: "getsentry/other",
          },
          { toolCallId: "call-idempotent-pr-create" },
        ),
      ).resolves.toMatchObject({
        objectAnnotations: [{ key: "getsentry/junior#691", title: "Typed PR" }],
        number: 691,
        subscribable: {
          identifier: "getsentry/junior#691",
        },
        url: "https://github.com/getsentry/junior/pull/691",
      });

      expect(ctx.egressRequests().map(({ operation }) => operation)).toEqual([
        "github.pull.create",
        "github.pull.assign",
        "github.pull.request_reviewers",
      ]);
      const assignment = ctx.egressRequests()[1].request;
      expect(assignment.url).toBe(
        "https://api.github.com/repos/getsentry/junior/issues/691/assignees",
      );
      await expect(assignment.json()).resolves.toEqual({
        assignees: ["dcramer"],
      });
      const reviewRequest = ctx.egressRequests()[2].request;
      expect(reviewRequest.url).toBe(
        "https://api.github.com/repos/getsentry/junior/pulls/691/requested_reviewers",
      );
      await expect(reviewRequest.json()).resolves.toEqual({
        reviewers: ["dcramer"],
      });
    },
  );

  it("returns legacy stored pull request results without stored input", async () => {
    process.env["GITHUB_WEBHOOK_SECRET"] = "test-secret";
    const ctx = githubToolsContext();
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );
    ctx.setState(
      "createPullRequest:local:test:github-tool:call-legacy-pr-create",
      {
        status: "completed",
        createdAtMs: Date.now(),
        number: 691,
        url: "https://github.com/getsentry/junior/pull/691",
      },
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          base: "main",
        },
        { toolCallId: "call-legacy-pr-create" },
      ),
    ).resolves.toMatchObject({
      number: 691,
      subscribable: {
        identifier: "getsentry/junior#691",
      },
      url: "https://github.com/getsentry/junior/pull/691",
    });

    expect(ctx.egressRequests()).toHaveLength(0);
  });

  it("refuses legacy pending pull request idempotency state", async () => {
    const ctx = githubToolsContext();
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );
    ctx.setState(
      "createPullRequest:local:test:github-tool:call-legacy-pending-pr-create",
      {
        status: "pending",
        createdAtMs: Date.now(),
      },
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/junior",
          title: "Typed PR",
          head: "dcramer/gh-660-pr-create",
          base: "main",
        },
        { toolCallId: "call-legacy-pending-pr-create" },
      ),
    ).rejects.toThrow("refusing to create a duplicate pull request");

    expect(ctx.egressRequests()).toHaveLength(0);
  });

  it("surfaces GitHub pull request validation error details", async () => {
    const ctx = githubToolsContext({
      actor: PULL_REQUEST_REQUESTER,
      egressFetch: async () =>
        new Response(
          JSON.stringify({
            message: "Validation Failed",
            errors: [
              {
                resource: "PullRequest",
                field: "base",
                code: "invalid",
              },
            ],
          }),
          { status: 422 },
        ),
    });
    const plugin = githubPlugin();
    const tool = bindPluginTool(
      plugin.hooks?.tools?.()?.["createPullRequest"],
      ctx as any,
    );

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/ops",
          title: "Typed PR",
          head: "inc-2297-eap-items-consumer-high-performance",
          base: "main",
        },
        { toolCallId: "call-invalid-pr-base" },
      ),
    ).rejects.toMatchObject({
      name: "PluginToolInputError",
      message:
        "GitHub pull request creation failed with HTTP 422: Validation Failed: resource=PullRequest field=base code=invalid. Check repo, head, and base, and fix any field that GitHub names.",
    });

    await expect(
      tool?.execute?.(
        {
          repo: "getsentry/ops",
          title: "Typed PR",
          head: "inc-2297-eap-items-consumer-high-performance",
          base: "master",
        },
        { toolCallId: "call-invalid-pr-base" },
      ),
    ).rejects.toThrow(
      "GitHub pull request creation failed with HTTP 422: Validation Failed: resource=PullRequest field=base code=invalid",
    );

    expect(ctx.egressRequests()).toHaveLength(2);
  });

  it("uses Git smart HTTP write evidence over conflicting read evidence", async () => {
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://github.com/getsentry/junior.git/git-receive-pack?service=git-upload-pack",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://github.com/getsentry/junior.git/git-upload-pack?service=git-receive-pack",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
  });

  it("selects installation identity for Git push discovery", async () => {
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://github.com/getsentry/junior.git/info/refs?service=git-receive-pack",
      }),
    ).toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
  });

  it("selects user-read for GitHub user identity requests", async () => {
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://api.github.com/user",
      }),
    ).toMatchObject({
      name: "user-read",
      access: "read",
      reason: "github.user-read",
    });
  });

  it("only treats Git smart HTTP service parameters as grant evidence on Git paths", async () => {
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://github.com/getsentry/junior.git/info/refs?service=git-upload-pack",
      }),
    ).toMatchObject({
      name: "installation-read",
      access: "read",
      reason: "github.git-read",
    });
    expect(
      await grantForEgress({
        method: "GET",
        url: "https://github.com/getsentry/junior/releases/download/v1.0.0/archive.tar.gz?service=git-receive-pack",
      }),
    ).toMatchObject({
      name: "installation-read",
      access: "read",
      reason: "github.api-read",
    });
  });

  it("routes pull request review and feedback writes to typed tools", async () => {
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
        bodyText: JSON.stringify({ event: "COMMENT", body: "review" }),
      }),
    ).rejects.toThrow("must use the github_submitPullRequestReview tool");
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/issues/comments/404/reactions",
        bodyText: JSON.stringify({ content: "+1" }),
      }),
    ).rejects.toThrow("must use the github_updatePullRequestFeedback tool");
    await expect(
      grantForEgress({
        method: "POST",
        operation: "github.pull.comment-reaction.create",
        url: "https://api.github.com/repos/getsentry/junior/issues/comments/404/reactions",
        bodyText: JSON.stringify({ content: "+1" }),
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
    });
  });

  it("routes issue comment edits and issue reactions to typed tools", async () => {
    await expect(
      grantForEgress({
        method: "PATCH",
        url: "https://api.github.com/repos/getsentry/junior/issues/comments/99",
      }),
    ).rejects.toThrow("must use the github_updateIssueComment tool");
    await expect(
      grantForEgress({
        method: "PATCH",
        operation: "github.issue.comment.update",
        url: "https://api.github.com/repos/getsentry/junior/issues/comments/99",
      }),
    ).resolves.toMatchObject({ name: "installation-write", access: "write" });
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/issues/3037/reactions",
      }),
    ).rejects.toThrow("must use the github_reactToIssue tool");
    await expect(
      grantForEgress({
        method: "POST",
        operation: "github.issue.reaction.create",
        url: "https://api.github.com/repos/getsentry/junior/issues/3037/reactions",
      }),
    ).resolves.toMatchObject({ name: "installation-write", access: "write" });
    await expect(
      grantForEgress({
        method: "DELETE",
        operation: "github.issue.comment.update",
        url: "https://api.github.com/repos/getsentry/junior/issues/comments/99",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  // github_createPullRequest owns the requester check, so no other path may
  // open a pull request. graphql-policy denies the GraphQL mutation.
  it("denies pull request creation outside github_createPullRequest", async () => {
    const toolOnly = "must use the github_createPullRequest tool";
    for (const [path, operation, denial] of [
      ["/repos/getsentry/junior/pulls", undefined, toolOnly],
      ["/repos/getsentry/junior/pulls", "github.pull.update", toolOnly],
      ["/repos/GetSentry/Junior/PULLS", undefined, toolOnly],
      [
        "/repos/getsentry/junior/pulls/",
        undefined,
        "This GitHub write request is not supported.",
      ],
    ] as const) {
      await expect(
        grantForEgress({
          method: "POST",
          ...(operation ? { operation } : undefined),
          url: `https://api.github.com${path}`,
        }),
      ).rejects.toThrow(denial);
    }
    await expect(
      grantForEgress({
        method: "POST",
        operation: "github.pull.create",
        url: "https://api.github.com/repos/getsentry/junior/pulls",
      }),
    ).resolves.toMatchObject({ access: "write" });
  });

  it("denies raw issue and pull request metadata updates", async () => {
    await expect(
      grantForEgress({
        method: "PATCH",
        url: "https://api.github.com/repos/getsentry/junior/issues/780",
      }),
    ).rejects.toThrow("must use the github_updateIssue tool");
    await expect(
      grantForEgress({
        method: "PATCH",
        operation: "github.pull.update",
        url: "https://api.github.com/repos/getsentry/junior/issues/780",
      }),
    ).rejects.toThrow("must use the github_updateIssue tool");
    await expect(
      grantForEgress({
        method: "PATCH",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780",
      }),
    ).rejects.toThrow("must use the github_updatePullRequest tool");
  });

  it("routes raw issue reads to github_getIssue", async () => {
    await expect(
      grantForEgress({
        method: "GET",
        url: "https://api.github.com/repos/getsentry/junior/issues/2768",
      }),
    ).rejects.toThrow("Use github_getIssue");
    await expect(
      grantForEgress({
        method: "GET",
        operation: "github.issue.get",
        url: "https://api.github.com/repos/getsentry/junior/issues/2768",
      }),
    ).resolves.toMatchObject({ access: "read" });
    await expect(
      grantForEgress({
        method: "GET",
        url: "https://api.github.com/repos/getsentry/junior/issues/2768/comments",
      }),
    ).resolves.toMatchObject({ access: "read" });
  });

  it("keeps unsupported repository writes outside the allowlist", async () => {
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/git/blobs",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  it("treats pull request review writes as bot-owned installation identity", async () => {
    await expect(
      grantForEgress({
        method: "POST",
        operation: "github.pull.review.create",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        bodyText: JSON.stringify({ event: "REQUEST_CHANGES", body: "nits" }),
        method: "POST",
        operation: "github.pull.review.create",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        bodyText: JSON.stringify({ event: "COMMENT", body: "looks fine" }),
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews/99/events",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "PUT",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews/99/dismissals",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/comments",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/comments/42/replies",
      }),
    ).rejects.toThrow("must use the github_commentOnPullRequest tool");
    await expect(
      grantForEgress({
        method: "POST",
        operation: "github.pull.comment.create",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/comments/42/replies",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "PATCH",
        url: "https://api.github.com/repos/getsentry/junior/pulls/comments/42",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "DELETE",
        url: "https://api.github.com/repos/getsentry/junior/pulls/comments/42",
      }),
    ).resolves.toMatchObject({
      name: "installation-write",
      access: "write",
      reason: "github.installation-write",
    });
    await expect(
      grantForEgress({
        method: "PUT",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/merge",
      }),
    ).rejects.toThrow("This GitHub write request is not supported.");
  });

  it("denies GitHub pull request approvals while allowing non-approve reviews", async () => {
    await expect(
      grantForEgress({
        bodyText: JSON.stringify({ event: "APPROVE", body: "lgtm" }),
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
      }),
    ).rejects.toThrow("You cannot approve GitHub pull requests");
    await expect(
      grantForEgress({
        bodyText: JSON.stringify({ event: "approve" }),
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews/99/events",
      }),
    ).rejects.toThrow("You cannot approve GitHub pull requests");
    await expect(
      grantForEgress({
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews/99/events",
      }),
    ).rejects.toThrow(
      "review submissions must include a parseable non-APPROVE event",
    );
    await expect(
      grantForEgress({
        bodyText: "event=APPROVE",
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
      }),
    ).rejects.toThrow("must use JSON bodies");
    await expect(
      grantForEgress({
        bodyText: JSON.stringify({ event: 1 }),
        method: "POST",
        url: "https://api.github.com/repos/getsentry/junior/pulls/780/reviews",
      }),
    ).rejects.toThrow(
      "review submissions must include a parseable non-APPROVE event",
    );
  });

  it("issues installation-write credentials without repository filter", async () => {
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    process.env["GITHUB_APP_ID"] = "123";
    process.env["GITHUB_INSTALLATION_ID"] = "456";
    process.env["GITHUB_APP_PRIVATE_KEY"] = privateKey;
    const requests = mockGitHubInstallationApi();
    const plugin = githubPlugin({
      appPermissions: {
        contents: "write",
      },
    });

    const result = await plugin.hooks?.issueCredential?.({
      actor: { platform: "system", name: "event" },
      grant: {
        name: "installation-write",
        access: "write",
        reason: "github.installation-write",
      },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: {},
    });

    expect(result?.type).toBe("lease");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      url: "https://api.github.com/app/installations/456/access_tokens",
      method: "POST",
      body: {},
      headers: expect.any(Object),
    });
  });

  it("issues read-only GitHub App installation credentials from plugin hooks", async () => {
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    process.env["GITHUB_APP_ID"] = "123";
    process.env["GITHUB_INSTALLATION_ID"] = "456";
    process.env["GITHUB_APP_PRIVATE_KEY"] = privateKey;

    const requests = mockGitHubInstallationApi();

    const plugin = githubPlugin({
      appPermissions: {
        contents: "write",
        issues: "write",
      },
    });
    const result = await plugin.hooks?.issueCredential?.({
      actor: { platform: "system", name: "scheduler" },
      grant: {
        name: "installation-read",
        access: "read",
        reason: "github.api-read",
      },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: {},
    });

    expect(result).toMatchObject({
      type: "lease",
      lease: {
        headerTransforms: [
          {
            domain: "api.github.com",
            headers: { Authorization: "Bearer installation-token" },
          },
          {
            domain: "github.com",
          },
        ],
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.github.com/app/installations/456/access_tokens",
      body: {
        permissions: {
          contents: "read",
          issues: "read",
          metadata: "read",
        },
      },
    });
  });

  it("caches implicit GitHub App installation permissions", async () => {
    const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    process.env["GITHUB_APP_ID"] = "123";
    process.env["GITHUB_INSTALLATION_ID"] = "456";
    process.env["GITHUB_APP_PRIVATE_KEY"] = privateKey;

    const requests = mockGitHubInstallationApi();

    const plugin = githubPlugin();
    const ctx = {
      actor: { platform: "system" as const, name: "scheduler" },
      grant: {
        name: "installation-read",
        access: "read" as const,
        reason: "github.api-read",
      },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: {},
    };

    await plugin.hooks?.issueCredential?.(ctx);
    await plugin.hooks?.issueCredential?.(ctx);

    const permissionReads = requests.filter(
      (request) =>
        request.method === "GET" &&
        request.url === "https://api.github.com/app/installations/456",
    );
    const tokenRequests = requests.filter((request) =>
      request.url.endsWith("/app/installations/456/access_tokens"),
    );
    expect(permissionReads).toHaveLength(1);
    expect(tokenRequests).toHaveLength(2);
    expect(tokenRequests.map((request) => request.body)).toEqual([
      {
        permissions: {
          contents: "read",
          issues: "read",
          metadata: "read",
          pull_requests: "read",
        },
      },
      {
        permissions: {
          contents: "read",
          issues: "read",
          metadata: "read",
          pull_requests: "read",
        },
      },
    ]);
  });

  it("requires user authorization context before issuing a user-write lease", async () => {
    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const missingActor = await plugin.hooks?.issueCredential?.({
      actor: { platform: "system", name: "scheduler" },
      grant: { name: "user-write", access: "write" },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: {},
    });

    expect(missingActor).toEqual({
      type: "needed",
      message:
        "GitHub write access requires a current user or delegated user credential subject.",
    });

    const missingToken = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        grant: { name: "user-write", access: "write" },
      }),
    );
    expect(missingToken).toMatchObject({
      type: "needed",
      authorization: {
        type: "oauth",
        provider: "github",
        scope: "repo",
      },
    });
  });

  it("issues a credential lease for a user-write grant from stored current-user tokens", async () => {
    mockGitHubUserApi();

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        grant: {
          name: "user-write",
          access: "write",
          reason: "github.user-write",
        },
        currentUserToken: {
          accessToken: "user-token",
          expiresAt: Date.now() + 60 * 60_000,
          refreshToken: "refresh-token",
          scope: "repo",
        },
      }),
    );

    expect(result).toMatchObject({
      type: "lease",
      lease: {
        account: {
          id: "12345",
          label: "actor",
          url: "https://github.com/actor",
        },
        authorization: {
          type: "oauth",
          provider: "github",
          scope: "repo",
        },
        headerTransforms: [
          {
            domain: "api.github.com",
            headers: { Authorization: "Bearer user-token" },
          },
          {
            domain: "github.com",
            headers: {
              Authorization: expect.stringMatching(/^Basic /),
            },
          },
          {
            domain: "uploads.github.com",
            headers: { Authorization: "Bearer user-token" },
          },
        ],
      },
    });
  });

  it("resolves the GitHub account and verified emails for user OAuth tokens", async () => {
    const requests = mockGitHubUserApi();
    const emailRequests = mockGitHubUserEmailsApi({
      payload: [
        { email: "actor@example.com", primary: true, verified: true },
        { email: "actor@users.noreply.github.com", verified: true },
        { email: "unverified@example.com", verified: false },
      ],
    });

    const plugin = githubPlugin();
    const account = await resolveGitHubOAuthAccount(plugin);

    expect(account).toEqual({
      handle: "actor",
      id: "12345",
      label: "actor",
      url: "https://github.com/actor",
      verifiedEmails: ["actor@example.com", "actor@users.noreply.github.com"],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://api.github.com/user",
      method: "GET",
    });
    expect(requests[0]?.headers["authorization"]).toBe("Bearer user-token");
    expect(emailRequests[0]?.headers["authorization"]).toBe(
      "Bearer user-token",
    );
  });

  it.each([
    [403, { message: "Resource not accessible by integration" }],
    [500, { message: "server error" }],
  ])(
    "resolves the GitHub account without emails when the emails lookup returns %i",
    async (status, payload) => {
      mockGitHubUserApi();
      mockGitHubUserEmailsApi({ payload, status });

      const account = await resolveGitHubOAuthAccount(githubPlugin());

      expect(account).toEqual({
        handle: "actor",
        id: "12345",
        label: "actor",
        url: "https://github.com/actor",
      });
    },
  );

  it("surfaces operational failures while lazily resolving GitHub account identity", async () => {
    mockGitHubUserApi({
      status: 500,
      payload: { message: "server error" },
    });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    await expect(
      plugin.hooks?.issueCredential?.(
        githubIssueCredentialContext({
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.user-write",
          },
          currentUserToken: {
            accessToken: "user-token",
            expiresAt: Date.now() + 60 * 60_000,
            refreshToken: "refresh-token",
            scope: "repo",
          },
        }),
      ),
    ).rejects.toThrow("server error");
  });

  it("issues a credential lease for a user-write grant from delegated subject tokens", async () => {
    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        actor: { platform: "system", name: "scheduler" },
        grant: {
          name: "user-write",
          access: "write",
          reason: "github.user-write",
        },
        credentialSubjectToken: {
          account: {
            id: "45678",
            label: "delegated",
          },
          accessToken: "delegated-token",
          expiresAt: Date.now() + 60 * 60_000,
          refreshToken: "delegated-refresh-token",
          scope: "repo",
        },
      }),
    );

    expect(result).toMatchObject({
      type: "lease",
      lease: {
        headerTransforms: [
          {
            domain: "api.github.com",
            headers: { Authorization: "Bearer delegated-token" },
          },
          {
            domain: "github.com",
            headers: {
              Authorization: expect.stringMatching(/^Basic /),
            },
          },
          {
            domain: "uploads.github.com",
            headers: { Authorization: "Bearer delegated-token" },
          },
        ],
      },
    });
  });

  it("requires reauthorization when GitHub user token refresh is rejected", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    mockGitHubRefresh(400, { error: "bad_refresh_token" });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        grant: {
          name: "user-write",
          access: "write",
          reason: "github.user-write",
        },
        currentUserToken: {
          accessToken: "stale-token",
          expiresAt: Date.now() + 60_000,
          refreshToken: "stale-refresh-token",
          scope: "repo",
        },
      }),
    );

    expect(result).toMatchObject({
      type: "needed",
      authorization: {
        type: "oauth",
        provider: "github",
        scope: "repo",
      },
    });
  });

  it("uses tokens refreshed by another request before refreshing a stale token", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";

    const staleToken = {
      accessToken: "stale-token",
      expiresAt: Date.now() + 60_000,
      refreshToken: "stale-refresh-token",
      scope: "repo",
    };
    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        grant: {
          name: "user-write",
          access: "write",
          reason: "github.user-write",
        },
        currentUserToken: staleToken,
        currentUserTokenReads: [
          staleToken,
          {
            account: {
              id: "12345",
              label: "actor",
              url: "https://github.com/actor",
            },
            accessToken: "fresh-token",
            expiresAt: Date.now() + 60 * 60_000,
            refreshToken: "fresh-refresh-token",
            scope: "repo",
          },
        ],
      }),
    );

    expect(result).toMatchObject({
      type: "lease",
      lease: {
        headerTransforms: [
          {
            domain: "api.github.com",
            headers: { Authorization: "Bearer fresh-token" },
          },
          {
            domain: "github.com",
            headers: {
              Authorization: expect.stringMatching(/^Basic /),
            },
          },
          {
            domain: "uploads.github.com",
            headers: { Authorization: "Bearer fresh-token" },
          },
        ],
      },
    });
  });

  it("serializes concurrent refresh requests and reuses the rotated token", async () => {
    const now = new Date("2026-06-01T12:00:00Z");
    const refreshTokenExpiresAt = now.getTime() + 30 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(now);
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    const refreshRequests = mockGitHubRefresh(200, {
      access_token: "fresh-token",
      expires_in: 3600,
      refresh_token: "fresh-refresh-token",
    });
    const store = new TestTokenStore();
    const storedToken: PluginStoredTokens = {
      account: {
        id: "12345",
        label: "actor",
        url: "https://github.com/actor",
      },
      accessToken: "stale-token",
      expiresAt: Date.now() + 60_000,
      refreshToken: "stale-refresh-token",
      refreshTokenExpiresAt,
      scope: "repo",
    };
    await store.set("U123", "github", storedToken);
    const currentUser = {
      userId: "U123",
      get: vi.fn(async () => await store.get("U123", "github")),
      set: vi.fn(async (tokens) => {
        await store.set("U123", "github", tokens);
      }),
      withRefresh: async <T>(callback: () => Promise<T>) =>
        await store.withRefresh(callback),
    };
    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const context = {
      actor: { type: "user" as const, userId: "U123" },
      grant: {
        name: "user-write",
        access: "write" as const,
        reason: "github.user-write",
      },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: { currentUser },
    };

    const [first, second] = await Promise.all([
      plugin.hooks?.issueCredential?.(context),
      plugin.hooks?.issueCredential?.(context),
    ]);

    expect(refreshRequests).toHaveLength(1);
    for (const result of [first, second]) {
      expect(result).toMatchObject({
        type: "lease",
        lease: {
          headerTransforms: [
            {
              domain: "api.github.com",
              headers: { Authorization: "Bearer fresh-token" },
            },
            {
              domain: "github.com",
              headers: {
                Authorization: expect.stringMatching(/^Basic /),
              },
            },
            {
              domain: "uploads.github.com",
              headers: { Authorization: "Bearer fresh-token" },
            },
          ],
        },
      });
    }
    await expect(store.get("U123", "github")).resolves.toMatchObject({
      refreshToken: "fresh-refresh-token",
      refreshTokenExpiresAt,
    });
  });

  it("uses the refreshed token expiry when GitHub returns one", async () => {
    const now = new Date("2026-06-01T12:00:00Z");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(now);
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    const oldRefreshTokenExpiresAt = now.getTime() + 30 * 24 * 60 * 60 * 1000;
    mockGitHubRefresh(200, {
      access_token: "fresh-token",
      expires_in: 3600,
      refresh_token: "fresh-refresh-token",
      refresh_token_expires_in: 7200,
    });

    const store = new TestTokenStore();
    const storedToken: PluginStoredTokens = {
      account: {
        id: "12345",
        label: "actor",
        url: "https://github.com/actor",
      },
      accessToken: "stale-token",
      expiresAt: Date.now() + 60_000,
      refreshToken: "stale-refresh-token",
      refreshTokenExpiresAt: oldRefreshTokenExpiresAt,
      scope: "repo",
    };
    await store.set("U123", "github", storedToken);
    const currentUser = {
      userId: "U123",
      get: vi.fn(async () => await store.get("U123", "github")),
      set: vi.fn(async (tokens) => {
        await store.set("U123", "github", tokens);
      }),
      withRefresh: async <T>(callback: () => Promise<T>) =>
        await store.withRefresh(callback),
    };
    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.({
      actor: { type: "user" as const, userId: "U123" },
      grant: {
        name: "user-write",
        access: "write",
        reason: "github.user-write",
      },
      db,
      log: pluginLog,
      plugin: { name: "github" },
      tokens: { currentUser },
    });

    expect(result?.type).toBe("lease");
    await expect(store.get("U123", "github")).resolves.toMatchObject({
      refreshToken: "fresh-refresh-token",
      refreshTokenExpiresAt: now.getTime() + 7200_000,
    });
  });

  it.each(["bad_refresh_token", "invalid_grant"])(
    "requires reauthorization when GitHub returns %s in a successful refresh response",
    async (errorCode) => {
      process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
      process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
      mockGitHubRefresh(200, { error: errorCode });

      const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
      const result = await plugin.hooks?.issueCredential?.(
        githubIssueCredentialContext({
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.user-write",
          },
          currentUserToken: {
            accessToken: "stale-token",
            expiresAt: Date.now() + 60_000,
            refreshToken: "stale-refresh-token",
            scope: "repo",
          },
        }),
      );

      expect(result).toMatchObject({
        type: "needed",
        authorization: {
          type: "oauth",
          provider: "github",
          scope: "repo",
        },
      });
    },
  );

  it("requires reauthorization when GitHub returns a malformed successful refresh response", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    mockGitHubRefresh(200, { error_description: "refresh token expired" });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    const result = await plugin.hooks?.issueCredential?.(
      githubIssueCredentialContext({
        grant: {
          name: "user-write",
          access: "write",
          reason: "github.user-write",
        },
        currentUserToken: {
          accessToken: "stale-token",
          expiresAt: Date.now() + 60_000,
          refreshToken: "stale-refresh-token",
          scope: "repo",
        },
      }),
    );

    expect(result).toMatchObject({
      type: "needed",
      authorization: {
        type: "oauth",
        provider: "github",
        scope: "repo",
      },
    });
  });

  it("surfaces operational GitHub user token refresh failures", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    mockGitHubRefresh(500, { error: "server_error" });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    await expect(
      plugin.hooks?.issueCredential?.(
        githubIssueCredentialContext({
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.user-write",
          },
          currentUserToken: {
            accessToken: "stale-token",
            expiresAt: Date.now() + 60_000,
            refreshToken: "stale-refresh-token",
            scope: "repo",
          },
        }),
      ),
    ).rejects.toThrow("GitHub user token refresh failed: 500 server_error");
  });

  it("surfaces successful GitHub refresh responses with operational OAuth errors", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    mockGitHubRefresh(200, { error: "server_error" });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    await expect(
      plugin.hooks?.issueCredential?.(
        githubIssueCredentialContext({
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.user-write",
          },
          currentUserToken: {
            accessToken: "stale-token",
            expiresAt: Date.now() + 60_000,
            refreshToken: "stale-refresh-token",
            scope: "repo",
          },
        }),
      ),
    ).rejects.toThrow("GitHub user token refresh failed: 200 server_error");
  });

  it("surfaces malformed successful GitHub refresh token responses after access token parsing", async () => {
    process.env["GITHUB_APP_CLIENT_ID"] = "client-id";
    process.env["GITHUB_APP_CLIENT_SECRET"] = "client-secret";
    mockGitHubRefresh(200, { access_token: "new-access-token" });

    const plugin = githubPlugin({ additionalUserScopes: ["repo"] });
    await expect(
      plugin.hooks?.issueCredential?.(
        githubIssueCredentialContext({
          grant: {
            name: "user-write",
            access: "write",
            reason: "github.user-write",
          },
          currentUserToken: {
            accessToken: "stale-token",
            expiresAt: Date.now() + 60_000,
            refreshToken: "stale-refresh-token",
            scope: "repo",
          },
        }),
      ),
    ).rejects.toThrow("OAuth token response missing refresh_token");
  });

  it("prepares git attribution hooks and sandbox git config", async () => {
    const { readdirSync, readFileSync, rmSync, statSync, writeFileSync } =
      await import("node:fs");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");

    const { calls, dir, gitConfigPath, sandbox } = await localSandbox();
    const hooksPath = gitHooksPath(dir);
    const ctx: SandboxPrepareHookContext = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      sandbox,
    };
    try {
      await githubPlugin().hooks?.sandboxPrepare?.(ctx);
      // A resumed sandbox already has the hooks, maybe from an older Junior.
      writeFileSync(join(hooksPath, "pre-commit"), "stale\n", { mode: 0o644 });
      await githubPlugin().hooks?.sandboxPrepare?.(ctx);

      // Each sandbox call is a provider round trip on every sandbox acquire.
      expect(calls).toEqual(["run bash", "run bash"]);
      const hookNames = ["prepare-commit-msg", ...REPOSITORY_HOOK_NAMES];
      expect(readdirSync(hooksPath).sort()).toEqual(hookNames.sort());
      for (const name of hookNames) {
        expect(statSync(join(hooksPath, name)).mode & 0o777).toBe(0o755);
      }
      expect(readFileSync(join(hooksPath, "pre-commit"), "utf8")).toBe(
        repositoryHook("pre-commit"),
      );
      const prepareCommitMsg = readFileSync(
        join(hooksPath, "prepare-commit-msg"),
        "utf8",
      );
      expect(prepareCommitMsg).toContain("JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS");
      expect(prepareCommitMsg).not.toContain("JUNIOR_GIT_COAUTHOR");
      expect(prepareCommitMsg).toContain(
        "Git author was not set to the configured identity",
      );

      const globalConfig = spawnSync(
        "git",
        ["config", "--file", gitConfigPath, "--list"],
        { encoding: "utf8" },
      );
      expect(globalConfig.stdout).toBe(
        `core.hookspath=${hooksPath}\n` +
          "commit.gpgsign=false\n" +
          "credential.helper=\n" +
          "http.emptyauth=true\n",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preloads workspace repositories through sandbox egress", async () => {
    const runs: Array<{ args?: string[]; env?: Record<string, string> }> = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [
        { repo: "getsentry/sentry", path: "repos/sentry" },
        { repo: "getsentry/junior", path: "repos/junior" },
      ],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: { args?: string[]; env?: Record<string, string> }) {
          runs.push(input);
          return {
            exitCode: input.args?.includes("rev-parse") ? 1 : 0,
            stderr: "",
            stdout: "",
          };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await githubPlugin().hooks?.workspacePrepare?.(ctx);

    expect(runs.map((run) => run.args)).toEqual([
      ["-p", "--", "repos"],
      ["-C", "repos/sentry", "rev-parse", "--is-inside-work-tree"],
      ["-rf", "--", "repos/sentry"],
      [
        "clone",
        "--quiet",
        "--",
        "https://github.com/getsentry/sentry.git",
        "repos/sentry",
      ],
      ["-p", "--", "repos"],
      ["-C", "repos/junior", "rev-parse", "--is-inside-work-tree"],
      ["-rf", "--", "repos/junior"],
      [
        "clone",
        "--quiet",
        "--",
        "https://github.com/getsentry/junior.git",
        "repos/junior",
      ],
    ]);
    expect(runs.filter((run) => run.env)).toHaveLength(4);
    expect(
      runs
        .filter((run) => run.env)
        .every(
          (run) =>
            run.env?.["GIT_CONFIG_GLOBAL"] === "/dev/null" &&
            run.env["GIT_CONFIG_NOSYSTEM"] === "1",
        ),
    ).toBe(true);
  });

  it("refreshes an existing workspace repository from its configured origin branch", async () => {
    const runs: string[][] = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/junior", path: "repos/junior" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: {
          args?: string[];
          cmd?: string;
          env?: Record<string, string>;
        }) {
          runs.push(input.args ?? []);
          if (input.cmd === "git") {
            // oxlint-disable-next-line vitest/no-conditional-expect -- only git commands carry this env.
            expect(input.env).toEqual({
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_CONFIG_NOSYSTEM: "1",
            });
          }
          return {
            exitCode: 0,
            stderr: "",
            stdout: input.args?.includes("symbolic-ref")
              ? "feature\n"
              : input.args?.includes("--symbolic-full-name")
                ? "refs/remotes/origin/stable\n"
                : input.args?.includes(
                      "/vercel/sandbox/.junior/workspace-refresh.XXXXXX",
                    )
                  ? "/vercel/sandbox/.junior/workspace-refresh.test\n"
                  : "",
          };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    const finalize = await githubPlugin().hooks?.workspacePrepare?.(ctx);
    await finalize?.();

    expect(runs).toEqual([
      ["-p", "--", "repos"],
      ["-C", "repos/junior", "rev-parse", "--is-inside-work-tree"],
      ["-C", "repos/junior", "symbolic-ref", "--quiet", "--short", "HEAD"],
      [
        "-C",
        "repos/junior",
        "rev-parse",
        "--symbolic-full-name",
        "@{upstream}",
      ],
      [
        "-c",
        "credential.helper=",
        "-C",
        "repos/junior",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "https://github.com/getsentry/junior.git",
        "+refs/heads/stable:refs/remotes/origin/stable",
      ],
      ["-C", "repos/junior", "reset", "--hard", "refs/remotes/origin/stable"],
      ["-C", "repos/junior", "clean", "-fd"],
    ]);
    expect(runs.some((args) => args[0] === "clone")).toBe(false);
  });

  it("refreshes a valid checkout without an upstream and preserves setup outputs", async () => {
    const runs: string[][] = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/junior", path: "repos/junior" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: { args?: string[] }) {
          runs.push(input.args ?? []);
          if (input.args?.includes("--symbolic-full-name")) {
            return { exitCode: 1, stderr: "no upstream", stdout: "" };
          }
          return {
            exitCode: 0,
            stderr: "",
            stdout: input.args?.includes("symbolic-ref")
              ? "feature\n"
              : input.args?.includes(
                    "/vercel/sandbox/.junior/workspace-refresh.XXXXXX",
                  )
                ? "/vercel/sandbox/.junior/workspace-refresh.test\n"
                : "",
          };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    const finalize = await githubPlugin().hooks?.workspacePrepare?.(ctx);
    await finalize?.();

    expect(runs.some((args) => args.includes("fetch"))).toBe(false);
    expect(runs).toContainEqual([
      "-C",
      "repos/junior",
      "reset",
      "--hard",
      "HEAD",
    ]);
    expect(runs).not.toContainEqual(["-rf", "--", "repos/junior"]);
  });

  it("refreshes a detached checkout without deleting setup outputs", async () => {
    const sha = "a".repeat(40);
    const runs: string[][] = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/junior", path: "repos/junior" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: { args?: string[] }) {
          runs.push(input.args ?? []);
          if (input.args?.includes("symbolic-ref")) {
            return { exitCode: 1, stderr: "detached", stdout: "" };
          }
          return {
            exitCode: 0,
            stderr: "",
            stdout: input.args?.includes("HEAD^{commit}")
              ? `${sha}\n`
              : input.args?.includes(
                    "/vercel/sandbox/.junior/workspace-refresh.XXXXXX",
                  )
                ? "/vercel/sandbox/.junior/workspace-refresh.test\n"
                : "",
          };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    const finalize = await githubPlugin().hooks?.workspacePrepare?.(ctx);
    await finalize?.();

    expect(runs.some((args) => args.includes("fetch"))).toBe(false);
    expect(runs).toContainEqual([
      "-C",
      "repos/junior",
      "reset",
      "--hard",
      "HEAD",
    ]);
    expect(runs).not.toContainEqual(["-rf", "--", "repos/junior"]);
  });

  it("clones a missing workspace repository after detecting no worktree", async () => {
    const runs: Array<{ args?: string[]; cmd?: string }> = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/junior", path: "repos/junior" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: { args?: string[]; cmd?: string }) {
          runs.push(input);
          if (input.args?.includes("rev-parse")) {
            return { exitCode: 1, stderr: "", stdout: "" };
          }
          return { exitCode: 0, stderr: "", stdout: "" };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await githubPlugin().hooks?.workspacePrepare?.(ctx);

    expect(runs.map((run) => run.args)).toEqual([
      ["-p", "--", "repos"],
      ["-C", "repos/junior", "rev-parse", "--is-inside-work-tree"],
      ["-rf", "--", "repos/junior"],
      [
        "clone",
        "--quiet",
        "--",
        "https://github.com/getsentry/junior.git",
        "repos/junior",
      ],
    ]);
  });

  it("replaces a partial checkout when an interrupted clone is retried", async () => {
    let cloneAttempts = 0;
    const runs: Array<{ args?: string[]; cmd: string }> = [];
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/junior", path: "repos/junior" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run(input: { args?: string[]; cmd: string }) {
          runs.push(input);
          if (input.cmd === "git") {
            if (input.args?.includes("--is-inside-work-tree")) {
              return {
                exitCode: cloneAttempts === 0 ? 1 : 0,
                stderr: "",
                stdout: "",
              };
            }
            if (input.args?.includes("--symbolic-full-name")) {
              return { exitCode: 1, stderr: "", stdout: "" };
            }
            if (input.args?.[0] === "clone") {
              cloneAttempts += 1;
              if (cloneAttempts === 1) {
                return { exitCode: 130, stderr: "interrupted", stdout: "" };
              }
            }
          }
          return { exitCode: 0, stderr: "", stdout: "" };
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await expect(githubPlugin().hooks?.workspacePrepare?.(ctx)).rejects.toThrow(
      "GitHub workspace clone failed",
    );
    const finalize = await githubPlugin().hooks?.workspacePrepare?.(ctx);
    await finalize?.();

    expect(
      runs.filter(
        (run) =>
          run.cmd === "rm" && run.args?.join(" ") === "-rf -- repos/junior",
      ),
    ).toHaveLength(2);
  });

  it("rejects reserved workspace checkout paths", async () => {
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/skills", path: "skills" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run() {
          throw new Error("workspace clone should not start");
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await expect(githubPlugin().hooks?.workspacePrepare?.(ctx)).rejects.toThrow(
      "Invalid workspace checkout path: skills",
    );
  });

  it("rejects reserved workspace checkout paths case-insensitively", async () => {
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [{ repo: "getsentry/skills", path: "Skills" }],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run() {
          throw new Error("workspace clone should not start");
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await expect(githubPlugin().hooks?.workspacePrepare?.(ctx)).rejects.toThrow(
      "Invalid workspace checkout path: Skills",
    );
  });

  it("rejects colliding workspace checkout paths case-insensitively", async () => {
    const ctx = {
      db,
      log: pluginLog,
      plugin: { name: "github" },
      repos: [
        { repo: "getsentry/sentry", path: "repos/sentry" },
        { repo: "acme/sentry", path: "repos/Sentry" },
      ],
      sandbox: {
        juniorRoot: "/vercel/sandbox/.junior",
        root: "/vercel/sandbox",
        async readFile() {
          return null;
        },
        async run() {
          throw new Error("workspace clone should not start");
        },
        async writeFile() {},
      },
    } as WorkspacePrepareHookContext;

    await expect(githubPlugin().hooks?.workspacePrepare?.(ctx)).rejects.toThrow(
      "Workspace checkout path collision: repos/Sentry",
    );
  });

  it("throws GitHubPluginSetupError when bot identity environment variables are missing", async () => {
    delete process.env["GITHUB_APP_BOT_NAME"];
    delete process.env["GITHUB_APP_BOT_EMAIL"];

    const plugin = githubPlugin();
    const before = beforeToolContext({
      email: "david@example.com",
      fullName: "David Cramer",
      userId: "U039RR91S",
      userName: "dcramer",
    });

    await expect(
      plugin.hooks?.beforeToolExecute?.(before.ctx as never),
    ).rejects.toThrow("Missing GITHUB_APP_BOT_NAME");
  });

  it("injects Junior author and committer identity", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const before = beforeToolContext({
      email: "david@example.com",
      fullName: "David Cramer",
      userId: "U039RR91S",
      userName: "dcramer",
    });

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env).toMatchObject({
      GIT_AUTHOR_NAME: "sentry-junior[bot]",
      GIT_AUTHOR_EMAIL: "bot@example.com",
      GIT_COMMITTER_NAME: "sentry-junior[bot]",
      GIT_COMMITTER_EMAIL: "bot@example.com",
      JUNIOR_GIT_AUTHOR_NAME: "sentry-junior[bot]",
      JUNIOR_GIT_AUTHOR_EMAIL: "bot@example.com",
    });
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <david@example.com>",
    );
  });

  it("gives the identity to any tool that runs commands, and only to those", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";
    const actor = { fullName: "David Cramer", userId: "U1", userName: "d" };

    // A tool that runs git in the Sandbox, such as publishArtifact. Its input
    // has no bash command, so no bash redirect applies.
    const runs = beforeToolContext(actor);
    runs.ctx.tool = {
      input: { command: "git clone https://github.com/getsentry/junior.git" },
      name: "publishArtifact",
      runsCommands: true,
    };
    await githubPlugin().hooks?.beforeToolExecute?.(runs.ctx as never);
    expect(runs.blocked).toBeUndefined();
    expect(runs.env).toMatchObject({
      GIT_COMMITTER_NAME: "sentry-junior[bot]",
      JUNIOR_GIT_AUTHOR_EMAIL: "bot@example.com",
    });

    const other = beforeToolContext(actor);
    other.ctx.tool = { input: {}, name: "readFile", runsCommands: false };
    await githubPlugin().hooks?.beforeToolExecute?.(other.ctx as never);
    expect(other.env).toEqual({});
  });

  it.each([
    [
      "git clone https://github.com/getsentry/junior.git",
      'github_cloneRepository with {"repo":"getsentry/junior"}',
    ],
    [
      "cd /tmp && git -C repos clone git@github.com:getsentry/junior.git",
      'github_cloneRepository with {"repo":"getsentry/junior"}',
    ],
    [
      "GIT_TERMINAL_PROMPT=0 gh repo clone getsentry/junior",
      'github_cloneRepository with {"repo":"getsentry/junior"}',
    ],
    [
      "gh repo clone https://github.com/getsentry/junior repos/junior",
      'github_cloneRepository with {"repo":"getsentry/junior"}',
    ],
    [
      "gh repo fork getsentry/junior --clone",
      'github_cloneRepository with {"repo":"getsentry/junior"}',
    ],
    [
      "gh repo clone junior",
      'github_cloneRepository with {"repo":"owner/name"}',
    ],
    ["git clone /vercel/sandbox/repos/junior /tmp/junior", undefined],
    ["git clone https://example.com/github.com/getsentry/junior", undefined],
    ["git fetch origin main", undefined],
    // A hooks path override skips the hook that sets commit attribution.
    ["git -c core.hooksPath=/dev/null commit -q -m 'feat: x'", "--no-verify"],
    ["git -C . -c core.hookspath= commit --amend --no-edit", "--no-verify"],
    ["git --config-env=core.hooksPath=HOOKS commit -m x", "--no-verify"],
    ["git -c commit.gpgsign=false commit --no-verify -m x", undefined],
    ["git config --get core.hooksPath", undefined],
  ])(
    "redirects bash Git commands on a best-effort basis: %s",
    async (command, redirectMessage) => {
      process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
      process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

      const before = beforeToolContext({
        fullName: "David Cramer",
        userId: "U039RR91S",
        userName: "dcramer",
      });
      before.ctx.tool.input.command = command;

      await githubPlugin().hooks?.beforeToolExecute?.(before.ctx as never);

      expect(before.blocked?.kind).toBe(
        redirectMessage ? "redirect" : undefined,
      );
      expect(
        before.blocked?.message.includes(redirectMessage ?? "") ?? false,
      ).toBe(Boolean(redirectMessage));
      // The hooks path redirect names `--no-verify`; the others are clones.
      expect(before.blocked?.reason).toBe(
        redirectMessage === undefined
          ? undefined
          : redirectMessage === "--no-verify"
            ? "git_hooks_path_override"
            : "github_clone_in_bash",
      );
    },
  );

  it.each([
    [
      "names switchWorkspace in the default Sandbox",
      async () => undefined,
      'Workspace "junior" includes getsentry/junior: call switchWorkspace with {"name":"junior"}.',
    ],
    [
      "names github_cloneRepository inside another Workspace",
      async () => ({ name: "sentry" }),
      'Call github_cloneRepository with {"repo":"getsentry/junior"}.',
    ],
  ])(
    "redirects a bash clone of a Workspace repository: %s",
    async (_name, active, expected) => {
      process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
      process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";
      const lookups: unknown[] = [];
      const before = beforeToolContext(
        { fullName: "David Cramer", userId: "U039RR91S", userName: "dcramer" },
        undefined,
        undefined,
        {
          active,
          findByRepository: async (input) => {
            lookups.push(input);
            return ["junior"];
          },
        },
      );
      before.ctx.tool.input.command =
        "git clone --depth=1 https://github.com/getsentry/junior.git";

      await githubPlugin().hooks?.beforeToolExecute?.(before.ctx as never);

      expect(lookups).toEqual([
        { provider: "github", repo: "getsentry/junior" },
      ]);
      expect(before.blocked).toEqual({
        kind: "redirect",
        message: expect.stringContaining(expected),
        reason: "github_clone_in_bash",
      });
    },
  );

  it("names github_cloneRepository when the Workspace lookup fails", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";
    const before = beforeToolContext(
      { fullName: "David Cramer", userId: "U039RR91S", userName: "dcramer" },
      undefined,
      undefined,
      {
        active: async () => undefined,
        findByRepository: async () => {
          throw new Error("database unavailable");
        },
      },
    );
    before.ctx.tool.input.command = "gh repo clone getsentry/junior";

    await githubPlugin().hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked?.message).toContain(
      'Call github_cloneRepository with {"repo":"getsentry/junior"}',
    );
  });

  it("prefers linked GitHub noreply emails for the current actor", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const before = beforeToolContext(
      {
        email: "david@example.com",
        fullName: "David Cramer",
        userId: "U039RR91S",
        userName: "dcramer",
      },
      undefined,
      async () => ({
        identity: {
          id: "slack-id",
          provider: "slack",
          providerSubjectId: "U039RR91S",
        },
        user: {
          id: "user-1",
          email: "david@example.com",
          displayName: "David Cramer",
          identities: [
            {
              id: "gh-id",
              provider: "github",
              providerSubjectId: "1473041",
              handle: "dcramer",
            },
          ],
        },
      }),
    );

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <1473041+dcramer@users.noreply.github.com>",
    );
  });

  it("records Junior as Git author and committer with human attribution", async () => {
    const { mkdtempSync, readFileSync, rmSync, writeFileSync } =
      await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");

    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const hook = await prepareCommitMsgHookFixture("unused\n");
    const before = beforeToolContext({
      email: "david@example.com",
      fullName: "David Cramer",
      userId: "U039RR91S",
      userName: "dcramer",
    });
    before.ctx.juniorRoot = hook.juniorRoot;
    await githubPlugin().hooks?.beforeToolExecute?.(before.ctx as never);

    const repoDir = mkdtempSync(join(tmpdir(), "junior-github-commit-"));

    const runGit = (...args: string[]) =>
      spawnSync("git", args, {
        cwd: repoDir,
        env: { ...process.env, ...before.env },
      });

    try {
      expect(runGit("init").status).toBe(0);
      writeFileSync(join(repoDir, "README.md"), "test\n");
      expect(runGit("add", "README.md").status).toBe(0);

      const commit = runGit(
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "test commit",
      );
      expect(commit.stderr.toString()).toBe("");
      expect(commit.status).toBe(0);

      const metadata = runGit("log", "-1", "--format=%an%n%ae%n%cn%n%ce%n%B");
      expect(metadata.status).toBe(0);
      expect(metadata.stdout.toString()).toBe(
        "sentry-junior[bot]\n" +
          "bot@example.com\n" +
          "sentry-junior[bot]\n" +
          "bot@example.com\n" +
          "test commit\n" +
          "\n" +
          "Co-Authored-By: David Cramer <david@example.com>\n" +
          "\n",
      );
      expect(readFileSync(join(repoDir, "README.md"), "utf8")).toBe("test\n");
    } finally {
      rmSync(hook.dir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("keeps existing co-authors and authors when a run with no human actor rewrites commits", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");

    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const hook = await prepareCommitMsgHookFixture("unused\n");
    const human = beforeToolContext({
      email: "david@example.com",
      fullName: "David Cramer",
      userId: "U039RR91S",
      userName: "dcramer",
    });
    human.ctx.juniorRoot = hook.juniorRoot;
    await githubPlugin().hooks?.beforeToolExecute?.(human.ctx as never);
    // A PR follow-up run, such as a failed check or review comment event.
    const event = beforeToolContext({ platform: "system", name: "event" });
    event.ctx.juniorRoot = hook.juniorRoot;
    await githubPlugin().hooks?.beforeToolExecute?.(event.ctx as never);
    expect(event.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe("");

    const repoDir = mkdtempSync(join(tmpdir(), "junior-github-rewrite-"));
    const git = (env: Record<string, string>, ...args: string[]) =>
      spawnSync(
        "git",
        [
          "-c",
          "commit.gpgsign=false",
          "-c",
          "init.defaultBranch=main",
          ...args,
        ],
        { cwd: repoDir, env: { ...process.env, ...env } },
      );
    const ok = (env: Record<string, string>, ...args: string[]) => {
      const result = git(env, ...args);
      expect(result.stderr.toString()).not.toContain("error");
      expect(result.status).toBe(0);
      return result.stdout.toString();
    };
    const coauthors = (rev = "HEAD") =>
      ok(
        {},
        "log",
        "-1",
        "--format=%(trailers:key=Co-authored-by,valueonly)",
        rev,
      ).trim();
    // A person pushes their own commit, outside Junior's hooks.
    const pushAsPerson = (...args: string[]) =>
      ok(
        {
          GIT_AUTHOR_NAME: "Pat Pusher",
          GIT_AUTHOR_EMAIL: "pat@example.com",
          GIT_COMMITTER_NAME: "Pat Pusher",
          GIT_COMMITTER_EMAIL: "pat@example.com",
        },
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      );

    try {
      ok(human.env, "init", "-q");
      writeFileSync(join(repoDir, "base.txt"), "base\n");
      ok(human.env, "add", ".");
      ok(human.env, "commit", "-q", "-m", "chore: base");
      ok(human.env, "checkout", "-q", "-b", "feature");
      writeFileSync(join(repoDir, "feature.txt"), "feature\n");
      ok(human.env, "add", ".");
      ok(human.env, "commit", "-q", "-m", "feat(x): Add feature");
      writeFileSync(join(repoDir, "shared.txt"), "pat\n");
      ok(human.env, "add", ".");
      // A squash-style message with co-authors in two trailer paragraphs.
      pushAsPerson(
        "commit",
        "-q",
        "-m",
        "fix(x): Tweak shared file\n\n" +
          "fix: first\n\n" +
          "Co-authored-by: Ann Early <ann@example.com>\n\n" +
          "fix: second\n\n" +
          "Co-authored-by: Ben Late <ben@example.com>",
      );
      ok(human.env, "checkout", "-q", "main");
      writeFileSync(join(repoDir, "shared.txt"), "main\n");
      ok(human.env, "add", ".");
      ok(human.env, "commit", "-q", "-m", "chore: move main");
      ok(human.env, "checkout", "-q", "feature");

      // Rebase onto the moved base, resolving a conflict on Pat's commit.
      expect(git(event.env, "rebase", "-q", "main").status).not.toBe(0);
      writeFileSync(join(repoDir, "shared.txt"), "resolved\n");
      ok(event.env, "add", "shared.txt");
      ok({ ...event.env, GIT_EDITOR: "true" }, "rebase", "--continue");
      expect(coauthors("HEAD~1")).toBe("David Cramer <david@example.com>");
      expect(coauthors()).toBe(
        "Ann Early <ann@example.com>\nBen Late <ben@example.com>",
      );
      expect(ok({}, "log", "-1", "--format=%an <%ae>")).toBe(
        "Pat Pusher <pat@example.com>\n",
      );

      ok(event.env, "reset", "-q", "--hard", "HEAD~1");
      ok(event.env, "commit", "-q", "--amend", "--no-edit");
      expect(coauthors()).toBe("David Cramer <david@example.com>");
      ok(event.env, "commit", "-q", "--amend", "-m", "feat(x): Reword");
      expect(coauthors()).toBe("David Cramer <david@example.com>");

      writeFileSync(join(repoDir, "feature.txt"), "fixed\n");
      ok(event.env, "commit", "-q", "-a", "--fixup=HEAD");
      ok(
        { ...event.env, GIT_SEQUENCE_EDITOR: "true" },
        "rebase",
        "-q",
        "-i",
        "--autosquash",
        "main",
      );
      expect(coauthors()).toBe("David Cramer <david@example.com>");

      const feature = ok({}, "rev-parse", "HEAD").trim();
      ok(event.env, "checkout", "-q", "main");
      ok(event.env, "cherry-pick", feature);
      expect(coauthors()).toBe("David Cramer <david@example.com>");
    } finally {
      rmSync(hook.dir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["simple-git-hooks in .git/hooks", ".git/hooks", false],
    ["husky in a repository core.hooksPath", ".husky/_", true],
  ])(
    "runs repository hooks from %s",
    async (_name, repositoryHooksDir, setsHooksPath) => {
      const {
        chmodSync,
        existsSync,
        mkdirSync,
        mkdtempSync,
        rmSync,
        writeFileSync,
      } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const { spawnSync } = await import("node:child_process");

      process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
      process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

      const hook = await prepareCommitMsgHookFixture("unused\n");
      const before = beforeToolContext({
        email: "david@example.com",
        fullName: "David Cramer",
        userId: "U039RR91S",
        userName: "dcramer",
      });
      before.ctx.juniorRoot = hook.juniorRoot;
      await githubPlugin().hooks?.beforeToolExecute?.(before.ctx as never);

      const repoDir = mkdtempSync(join(tmpdir(), "junior-github-commit-"));
      const runGit = (...args: string[]) =>
        spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
          cwd: repoDir,
          env: { ...process.env, ...before.env },
        });
      const writeRepositoryHook = (name: string, script: string) => {
        const path = join(repoDir, repositoryHooksDir, name);
        writeFileSync(path, `#!/bin/sh\n${script}\n`);
        chmodSync(path, 0o755);
      };

      try {
        expect(runGit("init").status).toBe(0);
        const configured = setsHooksPath
          ? runGit("config", "core.hooksPath", repositoryHooksDir).status
          : 0;
        expect(configured).toBe(0);
        mkdirSync(join(repoDir, repositoryHooksDir), { recursive: true });
        writeRepositoryHook("pre-commit", "touch .pre-commit-ran");
        writeRepositoryHook(
          "prepare-commit-msg",
          'printf "[repo] %s\\n" "$(cat "$1")" > "$1.tmp" && mv "$1.tmp" "$1"',
        );
        writeFileSync(join(repoDir, "README.md"), "test\n");
        expect(runGit("add", "README.md").status).toBe(0);

        const commit = runGit("commit", "-m", "test commit");
        expect(commit.stderr.toString()).toBe("");
        expect(commit.status).toBe(0);
        expect(existsSync(join(repoDir, ".pre-commit-ran"))).toBe(true);
        expect(runGit("log", "-1", "--format=%B").stdout.toString()).toBe(
          "[repo] test commit\n" +
            "\n" +
            "Co-Authored-By: David Cramer <david@example.com>\n" +
            "\n",
        );

        writeRepositoryHook(
          "pre-commit",
          'echo "repo check failed" >&2; exit 1',
        );
        const blocked = runGit("commit", "--allow-empty", "-m", "blocked");
        expect(blocked.status).not.toBe(0);
        expect(blocked.stderr.toString()).toContain("repo check failed");
      } finally {
        rmSync(hook.dir, { recursive: true, force: true });
        rmSync(repoDir, { recursive: true, force: true });
      }
    },
  );

  it("credits the primary and additional run actors as co-author trailers", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const runActor: TestActor = {
      email: "dave@example.com",
      fullName: "David Cramer",
      platform: "slack",
      teamId: "T1",
      userId: "U1",
    };
    const before = beforeToolContext(runActor, [
      // Same identity as the primary actor under a different display profile;
      // it must still be included only once because distinctness uses ids.
      { ...runActor, fullName: "Dave" },
      {
        email: "bob@example.com",
        fullName: "Bob Steer",
        platform: "slack",
        teamId: "T1",
        userId: "U2",
      },
      {
        email: "carol@example.com",
        fullName: "Carol Steer",
        platform: "slack",
        teamId: "T1",
        userId: "U3",
      },
    ]);
    before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"] =
      "Co-Authored-By: Model Supplied <model@example.com>";

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <dave@example.com>\nCo-Authored-By: Bob Steer <bob@example.com>\nCo-Authored-By: Carol Steer <carol@example.com>",
    );
  });

  it("omits a steering actor without a resolvable name or email, without denying the commit", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const runActor: TestActor = {
      email: "dave@example.com",
      fullName: "David Cramer",
      platform: "slack",
      teamId: "T1",
      userId: "U1",
    };
    const before = beforeToolContext(runActor, [
      runActor,
      {
        // No email: unresolvable for trailer purposes, must be omitted.
        fullName: "Bob Steer",
        platform: "slack",
        teamId: "T1",
        userId: "U2",
      },
      {
        // No display name: unresolvable for trailer purposes, must be omitted.
        email: "carol@example.com",
        platform: "slack",
        teamId: "T1",
        userId: "U3",
      },
    ]);

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <dave@example.com>",
    );
  });

  it("uses a later resolvable profile for a duplicate actor identity", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const runActor: TestActor = {
      platform: "slack",
      teamId: "T1",
      userId: "U1",
    };
    const before = beforeToolContext(runActor, [
      runActor,
      {
        email: "dave@example.com",
        fullName: "David Cramer",
        platform: "slack",
        teamId: "T1",
        userId: "U1",
      },
    ]);

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <dave@example.com>",
    );
  });

  it("dedups additional actors by resolved email and drops one matching the bot email", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const runActor: TestActor = {
      email: "dave@example.com",
      fullName: "David Cramer",
      platform: "slack",
      teamId: "T1",
      userId: "U1",
    };
    const before = beforeToolContext(runActor, [
      runActor,
      {
        email: "bob@example.com",
        fullName: "Bob Steer",
        platform: "slack",
        teamId: "T1",
        userId: "U2",
      },
      {
        // Distinct identity, same email as U2 case-insensitively: dedups to one trailer.
        email: "BOB@example.com",
        fullName: "Bob Steer (alt profile)",
        platform: "slack",
        teamId: "T1",
        userId: "U4",
      },
      {
        // Resolves to the bot's own email: must never surface as an actor trailer.
        email: "bot@example.com",
        fullName: "Bot Impersonator",
        platform: "slack",
        teamId: "T1",
        userId: "U5",
      },
    ]);

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <dave@example.com>\nCo-Authored-By: Bob Steer <bob@example.com>",
    );
  });

  it("credits the primary actor in a single-actor run", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const runActor: TestActor = {
      email: "dave@example.com",
      fullName: "David Cramer",
      platform: "slack",
      teamId: "T1",
      userId: "U1",
    };
    const before = beforeToolContext(runActor, [runActor]);
    before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"] =
      "Co-Authored-By: Model Supplied <model@example.com>";

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe(
      "Co-Authored-By: David Cramer <dave@example.com>",
    );
  });

  it.each([
    [
      "appends human actor trailers as one contiguous block and stays idempotent on rerun",
      "initial commit message\n",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "ignores matching trailer lines outside the final trailer block",
      "initial commit message\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "body details continue here\n",
      "initial commit message\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "body details continue here\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "extends an existing trailer block in place when some trailers are already present",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "deduplicates desired trailers already repeated in the final block",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "replaces model-supplied Junior aliases with host-derived human actors",
      "initial commit message\n" +
        "\n" +
        "Co-authored-by: sentry-junior[bot] <264270552+sentry-junior[bot]@users.noreply.github.com>\n" +
        "Co-authored-by: junior <noreply@getsentry.com>\n" +
        "Co-Authored-By: Junior <junior@sentry.io>\n" +
        "Co-authored-by: Model Supplied <model@example.com>\n",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "preserves other final trailers while replacing co-author attribution",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Signed-off-by: Reviewer <reviewer@example.com>\n",
      "initial commit message\n" +
        "\n" +
        "Signed-off-by: Reviewer <reviewer@example.com>\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "never extends a one-line subject that looks like a trailer",
      "chore: update deps\n",
      "chore: update deps\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "removes co-authors from every trailer paragraph, as in a squash message",
      "feat: first\n" +
        "\n" +
        "Co-Authored-By: Model Supplied <model@example.com>\n" +
        "\n" +
        "feat: second\n" +
        "\n" +
        "Co-authored-by: Other Model <other@example.com>\n",
      "feat: first\n" +
        "\n" +
        "feat: second\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n",
    ],
    [
      "adds trailers before the comment block Git adds for an editor",
      "initial commit message\n" + "\n" + "# Conflicts:\n" + "#\tREADME.md\n",
      "initial commit message\n" +
        "\n" +
        "Co-Authored-By: Bob Steer <bob@example.com>\n" +
        "Co-Authored-By: Carol Steer <carol@example.com>\n" +
        "\n" +
        "# Conflicts:\n" +
        "#\tREADME.md\n",
    ],
    [
      "leaves a message of only co-authors empty so Git aborts the commit",
      "Co-Authored-By: Model Supplied <model@example.com>\n",
      "\n",
    ],
  ])("%s", async (_name, initialMessage, expectedMessage) => {
    const { readFileSync, rmSync } = await import("node:fs");
    const { dir, messagePath, runHook } =
      await prepareCommitMsgHookFixture(initialMessage);

    const firstRun = runHook();
    expect(firstRun.stderr.toString()).toBe("");
    expect(firstRun.status).toBe(0);
    expect(readFileSync(messagePath, "utf8")).toBe(expectedMessage);
    expect(runHook().status).toBe(0);
    expect(readFileSync(messagePath, "utf8")).toBe(expectedMessage);

    rmSync(dir, { recursive: true, force: true });
  });

  it("uses Junior author identity when the human actor is unresolved", async () => {
    process.env["GITHUB_APP_BOT_NAME"] = "sentry-junior[bot]";
    process.env["GITHUB_APP_BOT_EMAIL"] = "bot@example.com";

    const plugin = githubPlugin();
    const before = beforeToolContext({
      fullName: "U039RR91S",
      userId: "U039RR91S",
      userName: "U039RR91S",
    });

    await plugin.hooks?.beforeToolExecute?.(before.ctx as never);

    expect(before.blocked).toBeUndefined();
    expect(before.env).toMatchObject({
      GIT_COMMITTER_NAME: "sentry-junior[bot]",
      GIT_COMMITTER_EMAIL: "bot@example.com",
      GIT_AUTHOR_NAME: "sentry-junior[bot]",
      GIT_AUTHOR_EMAIL: "bot@example.com",
      JUNIOR_GIT_AUTHOR_NAME: "sentry-junior[bot]",
      JUNIOR_GIT_AUTHOR_EMAIL: "bot@example.com",
    });
    expect(before.env["JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS"]).toBe("");
  });
});
