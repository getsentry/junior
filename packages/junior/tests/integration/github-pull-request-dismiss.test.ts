import type { AppContext } from "@/app/context";
import { githubPlugin } from "@sentry/junior-github";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { type createApp, defineJuniorPlugins } from "@/app";
import { recordConversationParticipant } from "@/chat/conversations/sql/participants";
import { juniorIdentities, juniorInboxItems } from "@/db/schema";
import {
  prepareSlackParentConversation,
  slackParentConversationId,
  slackSpawnInput,
} from "../fixtures/child-agents";
import { patchConfig } from "../fixtures/config";
import { migrateGitHubPlugin } from "../fixtures/github-objects";
import {
  API,
  BOT,
  openPullRequest,
  PULL_ID,
  PULL_URL,
  pullRequest,
  sendPullRequestWebhook,
  useGitHubAppEnv,
} from "../fixtures/github-pull-request";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { createTestApp } from "../fixtures/test-app";
import { signedInViewer } from "../fixtures/user";
import { mswServer } from "../msw/server";

/** The database of the test's app. */
const appDb = (app: AppContext) => app.sql.db();

const DASHBOARD = { baseURL: "https://junior.example.com" };
const person = slackSpawnInput.actor;
let app: Awaited<ReturnType<typeof createApp>>["app"];
let appContext: AppContext;
const sendGitHubWebhook = (event: string, payload: Record<string, unknown>) =>
  sendPullRequestWebhook(app, event, payload);

describe("a dismiss of a Junior pull request's ask", () => {
  useGitHubAppEnv();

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
        http.post(
          "https://api.github.com/app/installations/:installationId/access_tokens",
          async ({ request }) => {
            const { permissions } = (await request.json()) as {
              permissions?: { members?: string };
            };
            return HttpResponse.json({
              expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              token: permissions?.members === "read" ? "teams-token" : "token",
            });
          },
        ),
        http.delete(`${API}/requested_reviewers`, async ({ request }) => {
          if (github.refuse) {
            return HttpResponse.json(
              { message: "Resource not accessible by integration" },
              { status: 403 },
            );
          }
          // The pull request also has an open team review request, so GitHub
          // refuses a token that cannot read the teams.
          if (request.headers.get("authorization") !== "Bearer teams-token") {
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
      await sendGitHubWebhook("pull_request", {
        action: "opened",
        pull_request: pullRequest(body, false, "2026-07-01T12:00:00.000Z"),
      });
      await sendGitHubWebhook("pull_request", {
        action: "review_requested",
        pull_request: pullRequest(body, false, "2026-07-01T12:01:00.000Z"),
        requested_reviewer: { login: "pat" },
      });
      const [review] = await appDb(configured)
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.subjectId, PULL_ID));

      const apiFor = (viewer: Awaited<ReturnType<typeof signedInViewer>>) => {
        const api = new Hono<JuniorApiEnv>();
        api.use("*", async (context, next) => {
          context.set("viewer", viewer);
          await next();
        });
        api.route("/", createJuniorApi({ app: configured }));
        return api;
      };
      const api = apiFor(await signedInViewer(configured, "pat@example.com"));

      // Sam can see the public item, but its dismiss takes the person who
      // dismisses off GitHub's reviewers, so only Pat can act on it.
      await seedLinkedPerson(appContext, {
        email: "sam@example.com",
        slackUserId: "USAM",
      });
      const samApi = apiFor(
        await signedInViewer(configured, "sam@example.com"),
      );
      const samItems = (await (
        await samApi.request("http://localhost/api/inbox-items")
      ).json()) as { items: Array<{ canAnswer: boolean; id: string }> };
      expect(samItems.items).toEqual([
        expect.objectContaining({ canAnswer: false, id: review!.id }),
      ]);
      const samDismiss = await samApi.request(
        `http://localhost/api/inbox-items/${review!.id}/actions`,
        {
          body: JSON.stringify({ action: "dismiss" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      expect(samDismiss.status).toBe(403);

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
      await sendGitHubWebhook("pull_request_review", {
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
});
