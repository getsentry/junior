import { migrateGitHubPlugin } from "../fixtures/github-objects";
import type { AppContext } from "@/app/context";
import { githubPlugin } from "@sentry/junior-github";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { createApp, defineJuniorPlugins } from "@/app";
import { recordConversationParticipant } from "@/chat/conversations/sql/participants";
import {
  juniorConversations,
  juniorDestinations,
  juniorIdentities,
  juniorInboxItemAssignees,
  juniorInboxItems,
  juniorUsers,
} from "@/db/schema";
import type { InboxItemPayload } from "@/api/schema";
import {
  prepareSlackParentConversation,
  slackParentConversationId,
} from "../fixtures/child-agents";
import { readLiveCards } from "../fixtures/object-cards";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { signedInViewer } from "../fixtures/user";
import { mswServer } from "../msw/server";
import {
  API,
  BOT,
  DASHBOARD,
  PULL_ID,
  PULL_URL,
  appDb,
  cardNode,
  openPullRequest,
  person,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubAppEnv,
} from "../fixtures/github-pull-request";
import { patchConfig } from "../fixtures/config";
import { createTestApp } from "../fixtures/test-app";

let app: Awaited<ReturnType<typeof createApp>>["app"];
let appContext: AppContext;

describe("the requested reviewers of a Junior pull request", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("removes the person who dismisses from the requested reviewers, and a GitHub refusal keeps them", async () => {
    ({ app, context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    }));
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    const { fixture } = await prepareSlackParentConversation(appContext);
    // Pat requested the review from the Conversation.
    const [pat] = await appDb(appContext)
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.providerSubjectId, person.userId));
    await recordConversationParticipant(appContext.sql, {
      actorIdentityId: pat!.id,
      atMs: Date.now(),
      conversationId: slackParentConversationId,
    });
    const configured = patchConfig(appContext, { dashboard: DASHBOARD });
    try {
      await migrateGitHubPlugin(fixture.sql);
      const github = {
        approved: false,
        gone: false,
        refuse: true,
        reviewers: ["pat"],
      };
      const removed: unknown[] = [];
      mswServer.use(
        http.get(API, () =>
          github.gone
            ? HttpResponse.json({ message: "Not Found" }, { status: 404 })
            : HttpResponse.json({
                auto_merge: null,
                draft: false,
                head: { sha: "head-1" },
                html_url: PULL_URL,
                mergeable_state: "clean",
                merged: false,
                requested_reviewers: github.reviewers.map((login) => ({
                  login,
                })),
                state: "open",
                title: "fix: Check",
                user: { id: 264270552 },
              }),
        ),
        // GitHub answers 422 to a removal with a `pull_requests: write`
        // token while teams are still asked to review.
        http.post(
          "https://api.github.com/app/installations/:installationId/access_tokens",
          async ({ request }) =>
            HttpResponse.json({
              expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              token:
                "permissions" in ((await request.json()) as object)
                  ? "narrow-token"
                  : "installed-token",
            }),
        ),
        http.delete(`${API}/requested_reviewers`, async ({ request }) => {
          if (github.refuse) {
            return HttpResponse.json(
              { message: "Resource not accessible by integration" },
              { status: 403 },
            );
          }
          if (
            request.headers.get("authorization") !== "Bearer installed-token"
          ) {
            return HttpResponse.json(
              { message: "Validation Failed" },
              { status: 422 },
            );
          }
          removed.push(await request.json());
          github.reviewers = [];
          return HttpResponse.json({ requested_reviewers: [] });
        }),
        http.get(`${API}/commits`, () => HttpResponse.json([])),
        http.get(
          "https://api.github.com/repos/getsentry/junior/collaborators/pat/permission",
          () => HttpResponse.json({ permission: "write" }),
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
                  mergeStateStatus: "CLEAN",
                  reviewRequests: {
                    nodes: github.reviewers.map((login) => ({
                      requestedReviewer: { __typename: "User", login },
                    })),
                  },
                  reviews: {
                    // Sam approves after Pat dismissed the review ask.
                    nodes: github.approved
                      ? [
                          {
                            author: { __typename: "User", login: "sam" },
                            commit: { oid: "head-1" },
                            state: "APPROVED",
                            submittedAt: "2026-07-02T12:00:00Z",
                          },
                        ]
                      : [],
                    pageInfo: { hasPreviousPage: false, startCursor: null },
                  },
                  state: "OPEN",
                  timelineItems: { nodes: [] },
                  updatedAt: "2026-07-02T12:00:00Z",
                  title: "fix: Check",
                  url: PULL_URL,
                },
              },
            },
          }),
        ),
      );

      const body = await openPullRequest(configured);
      await sendGitHubWebhook(app, "pull_request", {
        action: "opened",
        pull_request: pullRequest(body, false, "2026-07-01T12:00:00.000Z"),
      });
      await sendGitHubWebhook(app, "pull_request", {
        action: "review_requested",
        pull_request: pullRequest(body, false, "2026-07-01T12:01:00.000Z"),
        requested_reviewer: { login: "pat" },
      });
      const [review] = await appDb(configured)
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.subjectId, PULL_ID));

      const viewer = await signedInViewer(configured, "pat@example.com");
      const api = new Hono<JuniorApiEnv>();
      api.use("*", async (context, next) => {
        context.set("viewer", viewer);
        await next();
      });
      api.route("/", createJuniorApi({ app: configured }));
      const dismiss = async () =>
        await api.request(
          `http://localhost/api/inbox-items/${review!.id}/actions`,
          {
            body: JSON.stringify({ action: "dismiss" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          },
        );
      const status = async () =>
        (
          await appDb(configured)
            .select({ status: juniorInboxItems.status })
            .from(juniorInboxItems)
            .where(eq(juniorInboxItems.id, review!.id))
        )[0]?.status;

      // GitHub refuses, so the dismiss fails and the item stays open.
      expect((await dismiss()).status).toBe(409);
      expect(await status()).toBe("open");

      github.refuse = false;
      expect((await dismiss()).status).toBe(200);
      expect(removed).toEqual([{ reviewers: ["pat"] }]);
      // Pat was the only person on it, so the item closes.
      expect(await status()).toBe("dismissed");

      // Pat dismissed only the review that GitHub asked of them. They still
      // own the pull request, so the merge ask comes to them once it is
      // approved, on a new item.
      github.approved = true;
      await sendGitHubWebhook(app, "pull_request_review", {
        action: "submitted",
        pull_request: { number: 1592, user: { login: BOT } },
        review: { state: "approved", user: { login: "sam" } },
      });
      const inbox = await api.request(
        "http://localhost/api/inbox-items?for=viewer",
      );
      const { items } = (await inbox.json()) as {
        items: Array<{ id: string; subject: { id: string } }>;
      };
      expect(items).toEqual([
        expect.objectContaining({
          subject: expect.objectContaining({ id: PULL_ID }),
        }),
      ]);
      expect(items[0]!.id).not.toBe(review!.id);

      // Once the pull request is gone from GitHub, nobody is left to
      // remove, so a dismiss still takes Pat off the item.
      github.gone = true;
      const dismissGone = await api.request(
        `http://localhost/api/inbox-items/${items[0]!.id}/actions`,
        {
          body: JSON.stringify({ action: "dismiss" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      expect(dismissGone.status).toBe(200);
    } finally {
      await fixture.close();
    }
  });
  it("puts a requested reviewer from outside a private Conversation on the item, without the Conversation", async () => {
    ({ app, context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    }));
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    // Out is not in the pull request's Conversation.
    await seedLinkedPerson(appContext, {
      email: "out@example.com",
      linked: { handle: "out", provider: "github", subjectId: "2004" },
      slackUserId: "U_OUT",
    });
    const { fixture } = await prepareSlackParentConversation(appContext);
    const [pat] = await appDb(appContext)
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(eq(juniorIdentities.providerSubjectId, person.userId));
    await recordConversationParticipant(appContext.sql, {
      actorIdentityId: pat!.id,
      atMs: Date.now(),
      conversationId: slackParentConversationId,
    });
    await appDb(appContext)
      .update(juniorDestinations)
      .set({ visibility: "private" });
    await appDb(appContext)
      .update(juniorConversations)
      .set({ visibility: "private" });
    const configured = patchConfig(appContext, { dashboard: DASHBOARD });
    try {
      await migrateGitHubPlugin(fixture.sql);
      const github = { reviewers: ["nolink"] };
      const removed: unknown[] = [];
      mswServer.use(
        http.get(API, () =>
          HttpResponse.json({
            auto_merge: null,
            draft: false,
            head: { sha: "head-1" },
            html_url: PULL_URL,
            mergeable_state: "clean",
            merged: false,
            requested_reviewers: github.reviewers.map((login) => ({ login })),
            state: "open",
            title: "fix: Check",
            user: { id: 264270552 },
          }),
        ),
        http.delete(`${API}/requested_reviewers`, async ({ request }) => {
          removed.push(await request.json());
          github.reviewers = github.reviewers.filter(
            (login) => login !== "out",
          );
          return HttpResponse.json({ requested_reviewers: [] });
        }),
        http.get(`${API}/commits`, () => HttpResponse.json([])),
        http.get(
          "https://api.github.com/repos/getsentry/junior/collaborators/:login/permission",
          () => HttpResponse.json({ permission: "write" }),
        ),
        // The branch has no rules, so no check must pass before a merge.
        http.get(
          "https://api.github.com/repos/getsentry/junior/rules/branches/main",
          () => HttpResponse.json([]),
        ),
        http.post("https://api.github.com/graphql", async ({ request }) => {
          const { query } = (await request.json()) as { query: string };
          // The pull request's card, with the reviewers GitHub requests now.
          if (query.includes("PullRequestCards")) {
            return HttpResponse.json({
              data: {
                p0: {
                  pullRequest: cardNode({
                    reviewDecision: null,
                    // More reviewers than the card keeps, so Out is not
                    // among the five that it lists.
                    reviewRequests: {
                      nodes: [
                        "r1",
                        "r2",
                        "r3",
                        "r4",
                        "r5",
                        ...github.reviewers,
                      ].map((login) => ({
                        requestedReviewer: { __typename: "User", login },
                      })),
                    },
                    title: "fix: Check",
                  }),
                },
              },
            });
          }
          return HttpResponse.json({
            data: {
              repository: {
                defaultBranchRef: { name: "main" },
                pullRequest: {
                  autoMergeRequest: null,
                  baseRef: {
                    associatedPullRequests: { totalCount: 0 },
                    refUpdateRule: null,
                  },
                  baseRefName: "main",
                  commits: { nodes: [] },
                  headRefOid: "head-1",
                  isDraft: false,
                  isInMergeQueue: false,
                  queueRemovalOrForcePush: { nodes: [] },
                  mergeStateStatus: "CLEAN",
                  reviewRequests: {
                    nodes: [...github.reviewers, "copilot"].map((login) => ({
                      requestedReviewer: {
                        __typename: login === "copilot" ? "Bot" : "User",
                        login,
                      },
                    })),
                  },
                  reviews: {
                    nodes: [],
                    pageInfo: { hasPreviousPage: false, startCursor: null },
                  },
                  state: "OPEN",
                  timelineItems: { nodes: [] },
                  updatedAt: "2026-07-02T12:00:00Z",
                  title: "fix: Check",
                  url: PULL_URL,
                },
              },
            },
          });
        }),
      );
      const reviewItem = async () => {
        const [item] = await appDb(configured)
          .select({ id: juniorInboxItems.id, status: juniorInboxItems.status })
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.subjectId, PULL_ID));
        if (!item) return undefined;
        const people = await appDb(configured)
          .select({ email: juniorUsers.primaryEmail })
          .from(juniorInboxItemAssignees)
          .innerJoin(
            juniorUsers,
            eq(juniorUsers.id, juniorInboxItemAssignees.userId),
          )
          .where(eq(juniorInboxItemAssignees.itemId, item.id));
        return { ...item, assignees: people.map((row) => row.email).sort() };
      };

      const body = await openPullRequest(configured);
      await sendGitHubWebhook(app, "pull_request", {
        action: "opened",
        pull_request: pullRequest(body, false, "2026-07-01T12:00:00.000Z"),
      });
      // The only reviewer has no linked account, so the review gets no
      // item. It is never up for grabs.
      await sendGitHubWebhook(app, "pull_request", {
        action: "review_requested",
        pull_request: pullRequest(body, false, "2026-07-01T12:01:00.000Z"),
        requested_reviewer: { login: "nolink" },
      });
      expect(await reviewItem()).toBeUndefined();

      github.reviewers = ["nolink", "out"];
      await sendGitHubWebhook(app, "pull_request", {
        action: "review_requested",
        pull_request: pullRequest(body, false, "2026-07-01T12:02:00.000Z"),
        requested_reviewer: { login: "out" },
      });
      const item = await reviewItem();
      expect(item).toMatchObject({
        assignees: ["out@example.com"],
        status: "open",
      });

      // Out sees the item and the pull request, but not the private
      // Conversation. A live read, such as the Inbox tools make, keeps the
      // card, and the page reads only the caches.
      const viewer = await signedInViewer(configured, "out@example.com");
      await readLiveCards(configured, viewer, [PULL_URL]);
      const api = new Hono<JuniorApiEnv>();
      api.use("*", async (context, next) => {
        context.set("viewer", viewer);
        await next();
      });
      api.route("/", createJuniorApi({ app: configured }));
      const listed = (await (
        await api.request("http://localhost/api/inbox-items?for=viewer")
      ).json()) as { items: InboxItemPayload[] };
      const card = listed.items.find(
        (listedItem) => listedItem.id === item!.id,
      );
      expect(card).toMatchObject({
        canAct: true,
        conversationIds: [],
        subject: {
          // Dismiss says that it also removes Out from the reviewers.
          dismissNote: "Also removes you from the reviewers on GitHub.",
          kind: "github:pull_request",
          url: PULL_URL,
        },
      });
      // No root tells the dashboard that the viewer cannot see it.
      expect(card).not.toHaveProperty("rootConversationId");

      const dismissed = await api.request(
        `http://localhost/api/inbox-items/${item!.id}/actions`,
        {
          body: JSON.stringify({ action: "dismiss" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      expect(dismissed.status).toBe(200);
      expect(removed).toEqual([{ reviewers: ["out"] }]);
      expect(await reviewItem()).toMatchObject({ status: "dismissed" });
      // A later webhook's next-action read keeps the App on the card.
      await sendGitHubWebhook(app, "pull_request", {
        action: "review_request_removed",
        pull_request: pullRequest(body, false, "2026-07-01T12:03:00.000Z"),
        requested_reviewer: { login: "out" },
      });
      const { object } = (await readLiveCards(configured, viewer, [PULL_URL]))
        .objects[0]!;
      expect(object.facts).toMatchObject({ reviewers: ["nolink", "copilot"] });
    } finally {
      await fixture.close();
    }
  });
});
