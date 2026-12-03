import { readConversationDetail } from "@/api/conversations/detail";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import type { User } from "@sentry/junior-plugin-api";
import { describe, expect, test, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { readCodeOverview } from "@/api/code/overview";
import { juniorCodeChanges, juniorConversationParticipants } from "@/db/schema";
import { readConversationFeedFromSql } from "@/api/conversations/list";
import { recordCodeChange } from "@/chat/code/store";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { createPluginCache } from "@/chat/plugins/cache";
import {
  createGitHubApp,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubApp,
  T0,
} from "../../../fixtures/github-objects";
import { recordOutboundRequests } from "../../../fixtures/object-cards";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { signedInViewer } from "../../../fixtures/user";
import {
  createTestAppContext,
  useAppContext,
} from "../../../fixtures/app-context";
import { createTestApp } from "../../../fixtures/test-app";

const testApp = useAppContext();

describe("conversation list sidebar annotations", () => {
  test("shows resource links as chips on viewable feed conversations", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    const publicId = "slack:C123:annotated-public";
    const privateId = "slack:D123:annotated-private";

    try {
      const appContext = createTestAppContext({
        plugins: [
          defineJuniorPlugin({
            manifest: {
              name: "github",
              displayName: "GitHub",
              description: "GitHub sidebar test plugin",
            },
            hooks: {
              conversationSidebar(ctx) {
                return {
                  annotationsByConversationId: Object.fromEntries(
                    Object.keys(ctx.annotationsByConversationId).map(
                      (conversationId) => [
                        conversationId,
                        [
                          {
                            icon: "circle-dot",
                            key: "github",
                            label: "junior",
                          },
                        ],
                      ],
                    ),
                  ),
                };
              },
            },
          }),
        ],
      });
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        conversationId: publicId,
        destination: {
          channelId: "C123",
          platform: "slack",
          teamId: "T123",
        },
        nowMs: 2_000,
        source: "slack",
        title: "Public annotated conversation",
        visibility: "public",
      });
      await store.recordActivity({
        conversationId: privateId,
        destination: {
          channelId: "D123",
          platform: "slack",
          teamId: "T123",
        },
        nowMs: 1_000,
        source: "slack",
        title: "Private annotated conversation",
        visibility: "private",
      });
      for (const conversationId of [publicId, privateId]) {
        const annotations = createPluginAnnotations({
          conversationId,
          db: fixture.sql.db(),
          plugin: "github",
        });
        await annotations.upsert({
          kind: "resource_link",
          key: "getsentry/junior#1081",
          url: "https://github.com/getsentry/junior/pull/1081",
        });
      }

      await createPluginAnnotations({
        conversationId: publicId,
        plugin: "junior",
        db: fixture.sql.db(),
      }).upsert({
        kind: "object",
        objectType: "automation",
        key: "daily",
        title: "Daily check",
        url: null,
      });
      const feed = await readConversationFeedFromSql(appContext);
      expect(feed).toMatchObject({
        conversations: [
          expect.objectContaining({
            conversationId: publicId,
            sidebarAnnotations: [
              // No link to read, so the chip shows only the type.
              { objectType: "automation", key: "daily", label: "Automation" },
              { icon: "circle-dot", key: "github", label: "junior" },
            ],
          }),
          expect.objectContaining({ conversationId: privateId }),
        ],
      });
      // Feed rows send only the chips. The detail sends the full annotations.
      for (const row of feed.conversations) {
        expect(row).not.toHaveProperty("annotations");
      }
      const detail = await readConversationDetail(appContext, publicId);
      expect(detail?.sidebarAnnotations).toEqual(
        feed.conversations.find((item) => item.conversationId === publicId)
          ?.sidebarAnnotations,
      );
      expect(detail?.annotations).toEqual([
        expect.objectContaining({
          objectType: "automation",
          key: "daily",
        }),
        expect.objectContaining({
          key: "getsentry/junior#1081",
          kind: "resource_link",
          // No link type reads the link, so its host is the label.
          label: "github.com",
          plugin: "github",
          url: "https://github.com/getsentry/junior/pull/1081",
        }),
      ]);
      expect(
        (await readConversationDetail(appContext, privateId))
          ?.sidebarAnnotations,
      ).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });

  test("search matches Annotations in the tree that the reader can see", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    const publicId = "slack:C123:roach-public";
    const childId = "agent:roach-child";
    const grandchildId = "agent:roach-grandchild";
    const privateId = "slack:D123:roach-private";

    try {
      await migrateSchema(fixture.sql);
      for (const [conversationId, visibility] of [
        [publicId, "public"],
        [privateId, "private"],
      ] as const) {
        await store.recordActivity({
          conversationId,
          destination: {
            channelId: visibility === "public" ? "C123" : "D123",
            platform: "slack",
            teamId: "T123",
          },
          nowMs: 1_000,
          source: "slack",
          title: "Tidy up the release",
          visibility,
        });
      }
      // A child agent opens the pull request, so its root must match.
      await store.createChild({
        childConversationId: childId,
        kind: "task",
        parentConversationId: publicId,
      });
      // A child of the child agent matches too, and its root shows once.
      await store.createChild({
        childConversationId: grandchildId,
        kind: "task",
        parentConversationId: childId,
      });
      await createPluginAnnotations({
        conversationId: grandchildId,
        db: fixture.sql.db(),
        plugin: "github",
      }).upsert({
        kind: "object",
        objectType: "code_change",
        key: "getsentry/snuba#5",
        subject: { id: "500", kind: "pull_request" },
        title: "Shard the uploads table",
        url: "https://github.com/getsentry/snuba/pull/5",
      });
      for (const conversationId of [childId, privateId]) {
        await createPluginAnnotations({
          conversationId,
          db: fixture.sql.db(),
          plugin: "github",
        }).upsert({
          kind: "object",
          objectType: "code_change",
          key: "getsentry/roach#12",
          subject: { id: "1200", kind: "pull_request" },
          title: "Retry flaky uploads",
          url: "https://github.com/getsentry/roach/pull/12",
        });
      }
      // GitHub renamed the repository later. The Annotations keep the old
      // key and link, and the code change records hold the new name.
      const { context: appContext } = await createTestApp({
        plugins: defineJuniorPlugins([githubPlugin()]),
      });
      await recordCodeChange(fixture.sql.db(), "github", {
        number: 12,
        openedAt: new Date(1_000),
        providerId: "1200",
        repository: { name: "getsentry/cockroach", providerId: "repo-roach" },
        state: "open",
        updatedAt: new Date(1_000),
      });

      const ids = async (q: string) =>
        (
          await readConversationFeedFromSql(appContext, { q })
        ).conversations.map((conversation) => conversation.conversationId);
      await expect(ids("roach")).resolves.toEqual([publicId]);
      await expect(ids("getsentry/roach#12")).resolves.toEqual([publicId]);
      await expect(ids("FLAKY uploads")).resolves.toEqual([publicId]);
      await expect(ids("snuba#5")).resolves.toEqual([publicId]);
      await expect(ids("uploads")).resolves.toEqual([publicId]);
      await expect(ids("getsentry/cockroach#12")).resolves.toEqual([publicId]);
      await expect(
        ids("https://github.com/getsentry/cockroach/pull/12"),
      ).resolves.toEqual([publicId]);
      await expect(
        ids("https://github.com/getsentry/roach/pull/12"),
      ).resolves.toEqual([publicId]);
      await expect(ids("getsentry/cockroach#13")).resolves.toEqual([]);
      // A word of every link matches no Conversation.
      await expect(ids("pull")).resolves.toEqual([]);
      await expect(ids("sentry/relay")).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  test("shows each row's objects from Junior's records of them, with its child agents' objects, even without their cache entries, and reads no provider", async () => {
    stubGitHubApp();
    const rootId = "slack:C123:live-chips";
    const childId = "agent:live-chips-child";
    try {
      const { app, context: appContext } = await createGitHubApp();
      await linkGitHubMember(appContext);
      const alice = await signedInViewer(appContext, "alice@example.com");
      const bob = await signedInViewer(appContext, "bob@example.com");
      const store = appContext.stores.conversations;
      await store.recordActivity({
        conversationId: rootId,
        destination: { channelId: "C123", platform: "slack", teamId: "T123" },
        nowMs: Date.now(),
        source: "slack",
        title: "Fix the uploads",
        visibility: "public",
      });
      await appContext.sql
        .db()
        .insert(juniorConversationParticipants)
        .values(
          [alice, bob].map((viewer) => ({
            lastMessageAt: new Date(),
            rootConversationId: rootId,
            userId: viewer.id,
          })),
        );
      // A child agent linked a pull request and an issue that someone else
      // opened.
      await store.createChild({
        childConversationId: childId,
        kind: "task",
        parentConversationId: rootId,
      });
      const annotations = createPluginAnnotations({
        conversationId: childId,
        db: appContext.sql.db(),
        plugin: "github",
      });
      await annotations.upsert({
        kind: "object",
        objectType: "code_change",
        key: "getsentry/junior#36",
        subject: { id: "36000", kind: "pull_request" },
        title: "Draft: retry uploads",
        url: `${GITHUB_REPO}/pull/36`,
      });
      await annotations.upsert({
        kind: "object",
        objectType: "task",
        key: "getsentry/junior#37",
        subject: { id: "37000", kind: "issue" },
        title: "Uploads fail",
        url: `${GITHUB_REPO}/issues/37`,
      });

      const chips = async (viewer: User) =>
        (
          await readConversationFeedFromSql(appContext, { viewer })
        ).conversations.find((row) => row.conversationId === rootId)
          ?.sidebarAnnotations;
      const titleOnly = [
        {
          key: "getsentry/junior#37",
          label: "junior",
          objectType: "task",
          title: "Uploads fail",
          url: `${GITHUB_REPO}/issues/37`,
        },
        {
          key: "getsentry/junior#36",
          label: "junior",
          objectType: "code_change",
          title: "Draft: retry uploads",
          url: `${GITHUB_REPO}/pull/36`,
        },
      ];
      const outbound = recordOutboundRequests();
      // The feed looks up a Slack workspace's domain once a day. No card
      // reads a provider.
      const cardReads = () =>
        outbound.urls.filter((url) => !url.endsWith("/api/team.info"));
      // Junior has no record of either object, so the row shows the
      // Annotations' titles and links.
      await expect(chips(alice)).resolves.toEqual(titleOnly);
      // Webhooks record the annotated objects. A webhook about an object
      // that no Annotation names adds no record.
      await sendGitHubWebhook(app, "pull_request", {
        action: "closed",
        pull_request: pullRequest(36, {
          merged: true,
          merged_at: T0,
          state: "closed",
          title: "Retry flaky uploads",
        }),
      });
      await sendGitHubWebhook(app, "pull_request", {
        action: "opened",
        pull_request: pullRequest(38),
      });
      await sendGitHubWebhook(app, "issues", {
        action: "closed",
        issue: {
          closed_at: T0,
          created_at: "2026-01-01T00:00:00Z",
          html_url: `${GITHUB_REPO}/issues/37`,
          id: 37000,
          number: 37,
          state: "closed",
          title: "Uploads fail",
          updated_at: T0,
        },
      });
      // The state shows without the cache entries that the webhooks also
      // write.
      const cache = createPluginCache(appContext, "github");
      await cache.delete("pulls:getsentry/junior#36");
      await cache.delete("issues:getsentry/junior#37");
      outbound.urls.length = 0;
      const recorded = [
        { ...titleOnly[0], status: "closed" },
        { ...titleOnly[1], status: "merged", title: "Retry flaky uploads" },
      ];
      await expect(chips(alice)).resolves.toEqual(recorded);
      // A reader who cannot see the repository but can read the
      // Conversation sees the same state.
      await expect(chips(bob)).resolves.toEqual(recorded);
      await expect(
        readConversationDetail(appContext, rootId, { viewer: alice }),
      ).resolves.toMatchObject({
        annotations: expect.arrayContaining([
          expect.objectContaining({
            key: "getsentry/junior#36",
            status: "merged",
          }),
          expect.objectContaining({
            key: "getsentry/junior#37",
            status: "closed",
          }),
        ]),
      });
      expect(cardReads()).toEqual([]);
      outbound.stop();
      // A renamed repository moves the pull request's link, and a deleted
      // issue loses its recorded state for good.
      await sendGitHubWebhook(app, "pull_request", {
        action: "edited",
        pull_request: pullRequest(36, {
          merged: true,
          merged_at: T0,
          state: "closed",
          title: "Retry flaky uploads",
          updated_at: "2026-01-02T05:00:00Z",
        }),
        repository: { full_name: "getsentry/junior-next", id: 2001 },
      });
      await sendGitHubWebhook(app, "issues", {
        action: "deleted",
        issue: {
          created_at: "2026-01-01T00:00:00Z",
          html_url: `${GITHUB_REPO}/issues/37`,
          id: 37000,
          number: 37,
          state: "closed",
          title: "Uploads fail",
          updated_at: "2026-01-02T05:00:00Z",
        },
      });
      // No later delivery brings the issue back.
      await sendGitHubWebhook(app, "issues", {
        action: "edited",
        issue: {
          closed_at: T0,
          created_at: "2026-01-01T00:00:00Z",
          html_url: `${GITHUB_REPO}/issues/37`,
          id: 37000,
          number: 37,
          state: "closed",
          title: "Uploads fail",
          updated_at: "2026-01-02T06:00:00Z",
        },
      });
      await expect(chips(alice)).resolves.toEqual([
        titleOnly[0],
        {
          ...recorded[1],
          label: "junior-next",
          url: "https://github.com/getsentry/junior-next/pull/36",
        },
      ]);
      // Only the annotated pull request has a record, and it is not
      // Junior's, so the Code pages leave it out.
      await expect(
        appContext.sql
          .db()
          .select({
            number: juniorCodeChanges.number,
            openedByJunior: juniorCodeChanges.openedByJunior,
          })
          .from(juniorCodeChanges),
      ).resolves.toEqual([{ number: 36, openedByJunior: false }]);
      await expect(
        readCodeOverview(appContext, appContext.sql.db()),
      ).resolves.toMatchObject({ changes: [] });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
