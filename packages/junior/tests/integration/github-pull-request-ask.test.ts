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
import { listThreadAnnotations } from "@/chat/plugins/annotations";
import { juniorInboxItems } from "@/db/schema";
import {
  prepareSlackParentThread,
  slackParentThreadId,
} from "../fixtures/child-agents";
import {
  readLiveCards,
  recordOutboundRequests,
} from "../fixtures/object-cards";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { signedInViewer } from "../fixtures/user";
import { blocksOf } from "../fixtures/slack/inbox-item-cards";
import { mswServer } from "../msw/server";
import {
  API,
  BOT,
  DASHBOARD,
  PULL_ID,
  PULL_URL,
  appDb,
  askStatus,
  cardNode,
  openPullRequest,
  person,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubAppEnv,
} from "../fixtures/github-pull-request";
import { patchConfig } from "../fixtures/config";
import { createPluginTaskQueueTestAdapter } from "../fixtures/plugin-task-queue";
import { createThreadWorkQueueTestAdapter } from "../fixtures/thread-work";
import { createTestApp } from "../fixtures/test-app";

let app: Awaited<ReturnType<typeof createApp>>["app"];
let appContext: AppContext;

describe("the ask of a Junior pull request", () => {
  beforeEach(() => {
    stubGitHubAppEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("closes the ask when the pull request merges, and changes no Annotation", async () => {
    const queue = createThreadWorkQueueTestAdapter();
    const tasks = createPluginTaskQueueTestAdapter();
    ({ app, context: appContext } = await createTestApp({
      conversationWorkQueue: () => queue,
      plugins: defineJuniorPlugins([githubPlugin()]),
      pluginTaskQueue: tasks.pluginTaskQueue,
    }));
    // A pull request item needs a person Junior knows: one for nobody is
    // not added.
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    const { fixture } = await prepareSlackParentThread(appContext);
    // The footer that links the pull request to its Conversation needs a
    // dashboard link.
    const configured = patchConfig(appContext, { dashboard: DASHBOARD });
    try {
      await migrateGitHubPlugin(fixture.sql);
      const github = { merged: false };
      mswServer.use(
        http.get(API, async () => {
          return HttpResponse.json({
            auto_merge: null,
            draft: false,
            head: { sha: "head-1" },
            html_url: PULL_URL,
            mergeable_state: "clean",
            merged: github.merged,
            requested_reviewers: [],
            state: github.merged ? "closed" : "open",
            title: "fix: Check",
            user: { id: 264270552 },
          });
        }),
        // The next-action check reads the pull request and its reviews.
        http.post("https://api.github.com/graphql", async () => {
          return HttpResponse.json({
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
                  reviewRequests: { nodes: [] },
                  reviews: {
                    nodes: [
                      {
                        author: { __typename: "User", login: "sam" },
                        commit: { oid: "head-1" },
                        state: "APPROVED",
                        submittedAt: "2026-07-02T12:00:00Z",
                      },
                    ],
                    pageInfo: { hasPreviousPage: false, startCursor: null },
                  },
                  state: github.merged ? "MERGED" : "OPEN",
                  timelineItems: { nodes: [] },
                  updatedAt: "2026-07-02T12:00:00Z",
                  title: "fix: Check",
                  url: PULL_URL,
                },
              },
            },
          });
        }),
        // The requester has write access, so they get the merge ask.
        http.get(
          "https://api.github.com/repos/getsentry/junior/collaborators/pat/permission",
          () => HttpResponse.json({ permission: "write", role_name: "write" }),
        ),
        http.get(`${API}/commits`, async () => {
          return HttpResponse.json([]);
        }),
      );

      const body = await openPullRequest(configured);
      await sendGitHubWebhook(app, "pull_request", {
        action: "opened",
        pull_request: pullRequest(body, false, "2026-07-01T12:00:00.000Z"),
      });
      await sendGitHubWebhook(app, "pull_request_review", {
        action: "submitted",
        pull_request: { number: 1592, user: { login: BOT } },
        review: { state: "approved", user: { login: "sam" } },
      });
      await tasks.deliver();
      expect(await askStatus(configured)).toBe("open");
      const annotations = () =>
        listThreadAnnotations(appDb(configured), slackParentThreadId);
      const before = await annotations();

      github.merged = true;
      await sendGitHubWebhook(app, "pull_request", {
        action: "closed",
        pull_request: pullRequest(body, true, "2026-07-03T12:00:00.000Z"),
      });

      expect(await askStatus(configured)).toBe("done");
      // Cards read the pull request live, so the merge writes no Annotation.
      expect(await annotations()).toEqual(before);
      // The merge starts a Turn, so the rest of the request can go on.
      expect(queue.takeMessageFor(slackParentThreadId)).toBeDefined();
    } finally {
      await fixture.close();
    }
  });
  it("asks for the review, then the merge, on one item that reads its title from GitHub", async () => {
    const tasks = createPluginTaskQueueTestAdapter();
    ({ app, context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
      pluginTaskQueue: tasks.pluginTaskQueue,
    }));
    await seedLinkedPerson(appContext, {
      email: "pat@example.com",
      linked: { handle: "pat", provider: "github", subjectId: "2002" },
      slackUserId: person.userId,
    });
    const { fixture } = await prepareSlackParentThread(appContext);
    const configured = patchConfig(appContext, { dashboard: DASHBOARD });
    try {
      await migrateGitHubPlugin(fixture.sql);
      // GitHub requests Pat's review until Pat reviews.
      const github = { approved: false, requested: true };
      // The title on GitHub changed after Junior opened the pull request.
      const title = "fix: Check the build";
      let cardReads = 0;
      // Runs once while a patch read waits on GitHub.
      let duringPatchRead: (() => Promise<void>) | undefined;
      mswServer.use(
        http.get(API, () =>
          HttpResponse.json({
            auto_merge: null,
            draft: false,
            head: { sha: "head-1" },
            html_url: PULL_URL,
            mergeable_state: "clean",
            merged: false,
            requested_reviewers: github.approved ? [] : [{ login: "pat" }],
            state: "open",
            title,
            user: { id: 264270552 },
          }),
        ),
        http.get(`${API}/commits`, () => HttpResponse.json([])),
        http.get(
          "https://api.github.com/repos/getsentry/junior/collaborators/pat/permission",
          () => HttpResponse.json({ permission: "write" }),
        ),
        http.post("https://api.github.com/graphql", async ({ request }) => {
          const { query } = (await request.json()) as { query: string };
          const reviewDecision = github.approved ? "APPROVED" : null;
          if (query.includes("PullRequestHeadFacts")) {
            const during = duringPatchRead;
            duringPatchRead = undefined;
            await during?.();
            return HttpResponse.json({
              data: {
                p0: {
                  pullRequest: {
                    commits: { nodes: [] },
                    databaseId: Number(PULL_ID),
                    headRefOid: "head-1",
                    mergeable: "MERGEABLE",
                    reviewDecision,
                    reviewRequests: { nodes: [] },
                    updatedAt: "2026-07-02T12:00:00Z",
                  },
                },
              },
            });
          }
          if (query.includes("PullRequestCards")) {
            cardReads += 1;
            return HttpResponse.json({
              data: {
                p0: {
                  pullRequest: cardNode({ reviewDecision, title }),
                },
              },
            });
          }
          // The next-action check reads the pull request and its reviews.
          return HttpResponse.json({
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
                    nodes: !github.requested
                      ? []
                      : [
                          {
                            requestedReviewer: {
                              __typename: "User",
                              login: "pat",
                            },
                          },
                        ],
                  },
                  reviews: {
                    nodes: github.approved
                      ? [
                          {
                            author: { __typename: "User", login: "pat" },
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
                  title,
                  url: PULL_URL,
                },
              },
            },
          });
        }),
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
      // A live read, such as the Inbox tools make, stores the card before
      // the review.
      await readLiveCards(configured, viewer, [PULL_URL]);
      expect(cardReads).toBe(1);
      const sendReview = async (state: string, login: string) =>
        await sendGitHubWebhook(app, "pull_request_review", {
          action: state === "dismissed" ? "dismissed" : "submitted",
          pull_request: { head: { sha: "head-1" }, number: 1592 },
          review: { state, user: { login } },
        });
      github.approved = true;
      github.requested = false;
      await sendReview("approved", "pat");
      await tasks.deliver({ name: "syncPullRequestAction" });

      // The item stores no link, and its Slack card title still links to
      // the pull request, from the code change records. The ask says the
      // rest, so the card's text is that one line.
      const card = [
        ...slackApiOutbox.calls("chat.postMessage"),
        ...slackApiOutbox.calls("chat.update"),
      ].at(-1);
      expect(
        blocksOf(card).find((block) => block.type === "markdown")?.text,
      ).toBe(
        `**[Ready to merge · getsentry/junior#1592 fix: Check](${PULL_URL})**`,
      );
      // The subject names one item, so the merge ask is the same item.
      expect(
        await appDb(configured)
          .select({
            id: juniorInboxItems.id,
            status: juniorInboxItems.status,
            subjectKind: juniorInboxItems.subjectKind,
          })
          .from(juniorInboxItems)
          .where(eq(juniorInboxItems.subjectId, PULL_ID)),
      ).toEqual([
        { id: review!.id, status: "open", subjectKind: "github:pull_request" },
      ]);

      const api = new Hono<JuniorApiEnv>();
      api.use("*", async (context, next) => {
        context.set("viewer", viewer);
        await next();
      });
      api.route("/", createJuniorApi({ app: configured }));
      // A page reads only the caches. The next-action read of the sync that
      // the review started wrote the approval into the card, before the
      // patch of the review runs.
      const outbound = recordOutboundRequests();
      const response = await api.request(
        "http://localhost/api/inbox-items?for=viewer",
      );
      outbound.stop();
      expect(outbound.urls).toEqual([]);
      expect(response.status).toBe(200);
      const { items } = (await response.json()) as {
        items: Array<{ id: string; subject: Record<string, unknown> }>;
      };
      // The stored next action names the ask. No Inbox column stores it.
      expect(items).toMatchObject([
        {
          id: review!.id,
          subject: {
            ask: "Ready to merge",
            id: PULL_ID,
            kind: "github:pull_request",
            label: "Pull request",
            object: { title, url: PULL_URL },
            url: PULL_URL,
          },
          // The name comes from the code change, which the webhooks wrote.
          title: "Ready to merge · getsentry/junior#1592 fix: Check",
        },
      ]);
      // The Conversation that waits on the viewer names the item the same
      // way.
      expect(
        await (
          await api.request("http://localhost/api/inbox-items/waiting-threads")
        ).json(),
      ).toMatchObject({
        threads: [
          {
            items: [
              {
                plugin: "github",
                title: "Ready to merge · getsentry/junior#1592 fix: Check",
              },
            ],
          },
        ],
      });
      // A filter by the pull request's title finds the item, though the
      // item stores no copy of it.
      expect(
        (
          (await (
            await api.request(
              "http://localhost/api/inbox-items?for=viewer&q=fix%3A%20Check",
            )
          ).json()) as { items: Array<{ id: string }> }
        ).items.map((item) => item.id),
      ).toEqual([review!.id]);
      expect(cardReads).toBe(1);

      // Pat's approval is dismissed while the patch that the approval
      // started waits on GitHub. GitHub answered that read before the
      // dismissal, so its approval does not stay.
      await sendReview("commented", "sam");
      duringPatchRead = async () => {
        github.approved = false;
        await sendReview("dismissed", "pat");
      };
      await tasks.deliver();
      const after = recordOutboundRequests();
      const again = (await (
        await api.request("http://localhost/api/inbox-items?for=viewer")
      ).json()) as {
        items: Array<{ id: string; subject: Record<string, unknown> }>;
      };
      after.stop();
      expect(after.urls).toEqual([]);
      // GitHub requires no review here, so the merge stays the ask.
      expect(again.items[0]).toMatchObject({
        subject: { ask: "Ready to merge" },
      });
      expect(JSON.stringify(again.items[0])).not.toContain('"approved"');
      expect(cardReads).toBe(1);
    } finally {
      await fixture.close();
    }
  });
});
