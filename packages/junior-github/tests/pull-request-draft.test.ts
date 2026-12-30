import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readGitHubDraftChoice,
  setGitHubDraftChoice,
  type GitHubDraftChoice,
} from "../src/pull-request-requesters/draft-choices";
import { createGitHubFixture } from "./github-db";
import { installationTokenResponse, mswServer } from "./msw";
import { memoryState } from "./plugin-harness";
import {
  mockGitHub,
  route,
  seedJuniorPullRequest,
  stubGitHubAppEnv,
  type GitHubState,
  type InboxItemCall,
} from "./pull-request-action-harness";
import {
  checkSuiteCompleted,
  pullRequestAction,
  reviewRequested,
  reviewRequestRemoved,
  reviewSubmitted,
} from "./pull-request-webhooks";

const target = { number: 946, repositoryFullName: "getsentry/junior" };
const CODE_OWNED = {
  codeOwners: "* @getsentry/owners",
  files: ["src/index.ts"],
};

describe("Junior draft step", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function draft(github: Partial<GitHubState> = {}): GitHubState {
    return {
      draft: true,
      mergeableStates: ["draft"],
      merged: false,
      requiredChecks: ["test"],
      checks: [{ conclusion: "SUCCESS", name: "test", status: "COMPLETED" }],
      reviews: [],
      state: "open",
      ...github,
    };
  }

  async function steps(
    github: GitHubState,
    webhook = checkSuiteCompleted(),
    choice?: GitHubDraftChoice,
    state = memoryState(),
  ) {
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    if (choice) await setGitHubDraftChoice(state, target, choice);
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      await route(fixture, calls, [], { close: 0 }, [], state).handler(webhook);
      return requests.filter(
        (request) => request === "mark ready" || request.startsWith("request"),
      );
    } finally {
      await fixture.close();
    }
  }

  it("marks a draft ready once its required checks pass", async () => {
    const github = draft({ checks: [] });
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    const readScopes = new Set<string>();
    mockGitHub(github, requests);
    mswServer.use(
      http.post(
        "https://api.github.com/app/installations/456/access_tokens",
        async ({ request }) => {
          const { permissions } = (await request.json()) as {
            permissions?: Record<string, string>;
          };
          if (permissions && !Object.values(permissions).includes("write")) {
            readScopes.add(JSON.stringify(permissions));
          }
          return installationTokenResponse();
        },
      ),
    );
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      expect(requests).not.toContain("mark ready");

      github.checks = [
        { conclusion: "SUCCESS", name: "test", status: "COMPLETED" },
      ];
      await webhook.handler(checkSuiteCompleted());
      expect(
        requests.filter(
          (request) =>
            request === "mark ready" || request.startsWith("request"),
        ),
      ).toEqual(["mark ready", "request Requester"]);
      expect(github.draft).toBe(false);
      expect(readScopes.size).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  it("asks the requester with one readiness read, shows the ask without reading again, skips the echo of its own request, and does not ask again", async () => {
    const github = draft(CODE_OWNED);
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      expect(requests).toEqual([
        "pull",
        "draft readiness",
        "request Requester",
      ]);
      expect(calls).toMatchObject([
        { kind: "upsert", notice: { ask: "Review requested" } },
      ]);

      await webhook.handler(
        reviewRequested(github, "Requester", new Date().toISOString()),
      );
      expect(requests).toHaveLength(3);
      expect(calls).toHaveLength(1);

      await webhook.handler(
        reviewRequested(github, "Requester", new Date().toISOString()),
      );
      expect(requests.slice(3)).toEqual(["pull", "draft readiness"]);
    } finally {
      await fixture.close();
    }
  });

  it("does not ask a requester again who removed their own review request", async () => {
    const github = draft(CODE_OWNED);
    const fixture = await createGitHubFixture();
    const calls: InboxItemCall[] = [];
    const requests: string[] = [];
    mockGitHub(github, requests);
    try {
      await seedJuniorPullRequest(fixture, "slack:C123:1712345.0001");
      const webhook = route(fixture, calls);
      await webhook.handler(checkSuiteCompleted());
      await webhook.handler(
        reviewRequested(github, "Requester", "2026-07-02T10:00:00Z"),
      );
      expect(requests).toContain("request Requester");

      requests.length = 0;
      await webhook.handler(
        reviewRequestRemoved(github, "Requester", "2026-07-02T11:00:00Z"),
      );
      await webhook.handler(checkSuiteCompleted());
      expect(requests).not.toContain("request Requester");
      expect(calls.at(-1)).toMatchObject({ kind: "close" });
    } finally {
      await fixture.close();
    }
  });

  it.each<{ github: Partial<GitHubState>; name: string; steps: string[] }>([
    {
      github: {
        codeOwners: "* @getsentry/owners",
        files: ["src/index.ts"],
      },
      name: "marking it ready would ask code owners",
      steps: ["request Requester"],
    },
    {
      github: {
        codeOwners: ["* @getsentry/owners", "/docs/generated/"].join("\n"),
        files: ["docs/generated/api.txt"],
      },
      name: "the last matching CODEOWNERS rule has no owners",
      steps: ["mark ready", "request Requester"],
    },
    {
      github: { agentsMd: "Open pull requests as drafts." },
      name: "AGENTS.md mentions drafts",
      steps: ["request Requester"],
    },
    {
      github: { codeOwners: "* @getsentry/owners", files: null },
      name: "GitHub does not list the changed files",
      steps: [],
    },
    {
      github: { requestedReviewers: ["Requester"] },
      name: "it already asks the requester",
      steps: ["mark ready"],
    },
    {
      github: {
        reviewRequestRemovals: [
          {
            actor: "Requester",
            at: "2026-07-02T11:00:00Z",
            login: "Requester",
          },
        ],
        reviewRequests: [{ at: "2026-07-02T10:00:00Z", login: "Requester" }],
      },
      name: "the requester removed their own review request",
      steps: ["mark ready"],
    },
    {
      github: { reviewDecision: "CHANGES_REQUESTED" },
      name: "a reviewer requests changes",
      steps: [],
    },
    {
      github: {
        checks: [{ conclusion: "FAILURE", name: "test", status: "COMPLETED" }],
      },
      name: "a required check failed",
      steps: [],
    },
  ])("when $name, does $steps", async ({ github, steps: expected }) => {
    expect(await steps(draft(github))).toEqual(expected);
  });

  it.each<{
    choice: GitHubDraftChoice;
    github: Partial<GitHubState>;
    steps: string[];
  }>([
    {
      choice: "mark_ready",
      github: CODE_OWNED,
      steps: ["mark ready", "request Requester"],
    },
    {
      choice: "mark_ready",
      github: { agentsMd: "A person marks drafts ready." },
      steps: ["mark ready", "request Requester"],
    },
    { choice: "keep_draft", github: {}, steps: ["request Requester"] },
    {
      choice: "keep_draft",
      github: { requestedReviewers: ["Requester"] },
      steps: [],
    },
    { choice: "leave", github: {}, steps: [] },
  ])(
    "when the requester chose $choice, does $steps",
    async ({ choice, github, steps: expected }) => {
      expect(await steps(draft(github), checkSuiteCompleted(), choice)).toEqual(
        expected,
      );
    },
  );

  it.each<{ choice: GitHubDraftChoice; steps: string[] }>([
    { choice: "keep_draft", steps: [] },
    { choice: "leave", steps: [] },
  ])(
    "when the requester chose $choice and approves, does $steps",
    async ({ choice, steps: expected }) => {
      const approved = draft({
        reviews: [{ state: "APPROVED", user: { login: "Requester" } }],
      });
      expect(
        await steps(
          approved,
          reviewSubmitted("approved", { login: "Requester" }),
          choice,
        ),
      ).toEqual(expected);
    },
  );

  it("drops the choice once code marks the draft ready", async () => {
    const state = memoryState();
    await steps(draft(), checkSuiteCompleted(), "mark_ready", state);
    expect(await readGitHubDraftChoice(state, target)).toBeUndefined();
  });

  it.each([
    {
      name: "a person",
      sender: { login: "Requester", type: "User" },
      steps: [],
    },
    {
      name: "Junior",
      sender: { login: "sentry-junior[bot]", type: "Bot" },
      steps: ["mark ready", "request Requester"],
    },
  ])(
    "when $name converts it to a draft, does $steps",
    async ({ sender, steps: expected }) => {
      const webhook = pullRequestAction(
        "converted_to_draft",
        false,
        undefined,
        undefined,
        sender,
      );
      expect(await steps(draft(), webhook)).toEqual(expected);
    },
  );

  it.each<{ github: Partial<GitHubState>; name: string; steps: string[] }>([
    {
      github: CODE_OWNED,
      name: "marks a held draft ready",
      steps: ["mark ready"],
    },
    {
      github: { agentsMd: "A person marks drafts ready." },
      name: "keeps a draft that AGENTS.md leaves to a person",
      steps: [],
    },
  ])(
    "when the requester approves, $name",
    async ({ github, steps: expected }) => {
      expect(
        await steps(
          draft({
            ...github,
            reviews: [{ state: "APPROVED", user: { login: "Requester" } }],
          }),
          reviewSubmitted("approved", { login: "Requester" }),
        ),
      ).toEqual(expected);
    },
  );
});
