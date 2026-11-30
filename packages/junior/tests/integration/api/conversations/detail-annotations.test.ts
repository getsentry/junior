import { getAppContext } from "@/app/context";
import { githubPlugin } from "@sentry/junior-github";
import { encodeObjectImageRef } from "@sentry/junior-plugin-api";
import { sentryPlugin } from "@sentry/junior-sentry";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import { readConversationDetail } from "@/api/conversations/detail";
import type { JuniorApiEnv } from "@/api/route";
import {
  CONVERSATION_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
  conversationDetailReportSchema,
} from "@/api/schema";
import { createApp, defineJuniorPlugins } from "@/app";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { decodeImageId } from "@/chat/images/ids";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { installTestAppContext } from "../../../fixtures/app-context";
import { storeConversationMetadataFixture } from "../../../fixtures/conversation-metadata";
import {
  checkRuns,
  createGitHubApp,
  GITHUB_API,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  sendGitHubWebhook,
  stubGitHubApp,
  stubGraphql,
  T0,
} from "../../../fixtures/github-objects";
import {
  readLiveCards,
  recordOutboundRequests,
} from "../../../fixtures/object-cards";
import { createPluginTaskQueueTestAdapter } from "../../../fixtures/plugin-task-queue";
import { signedInViewer } from "../../../fixtures/user";
import { mswServer } from "../../../msw/server";

describe("conversation detail annotations", () => {
  it("only returns annotations to viewers with private-content access", async () => {
    const conversationId = "slack:C-private:annotated-detail";
    await getAppContext().stores.conversations.recordActivity({
      actor: {
        email: "Participant@Example.com",
        platform: "slack",
        slackUserId: "U-participant",
        teamId: "TPRIVATE",
      },
      conversationId,
      destination: {
        channelId: "CPRIVATE",
        platform: "slack",
        teamId: "TPRIVATE",
      },
      nowMs: 1,
      source: "slack",
      title: "Private annotated conversation",
      visibility: "private",
    });
    const annotations = createPluginAnnotations({
      conversationId,
      db: getAppContext().sql.db(),
      plugin: "github",
    });
    await annotations.upsert({
      kind: "resource_link",
      key: "getsentry/junior#1081",
      url: "https://github.com/getsentry/junior/pull/1081",
    });
    await storeConversationMetadataFixture(getAppContext().sql.db(), {
      conversationId,
      summary: "The private summary is participant-only.",
    });

    const hidden = await readConversationDetail(
      getAppContext(),
      conversationId,
    );
    expect(hidden).toMatchObject({
      annotations: [],
      eventHistory: { status: "redacted" },
    });
    expect(hidden).not.toHaveProperty("summary");
    await expect(
      readConversationDetail(getAppContext(), conversationId, {
        viewer: await signedInViewer(
          getAppContext(),
          "participant@example.com",
        ),
      }),
    ).resolves.toMatchObject({
      summary: "The private summary is participant-only.",
      annotations: [
        {
          key: "getsentry/junior#1081",
          kind: "resource_link",
          // No plugin reads the link, so its host is the label.
          label: "github.com",
          plugin: "github",
          url: "https://github.com/getsentry/junior/pull/1081",
        },
      ],
      eventHistory: { status: "available" },
    });
  });

  it("shows each annotation's stored object to anyone who can read the Conversation, and reads no provider", async () => {
    // createApp installs its plugins; the next test starts without them.
    installTestAppContext();
    stubGitHubApp();
    const attachment =
      "https://github.com/user-attachments/assets/0f8c2d6e-5a4b-4c3d-9e8f-7a6b5c4d3e2f";
    mswServer.use(
      http.get(`${GITHUB_API}/pulls/35`, () =>
        HttpResponse.json(
          pullRequest(35, {
            body: `Before and after:\n\n![after](${attachment})`,
            merged: true,
            state: "closed",
            title: "Show screenshots on cards",
          }),
        ),
      ),
      // What GitHub shows signed out.
      http.get(
        `${GITHUB_REPO}/pull/35`,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    await createApp({ plugins: defineJuniorPlugins([githubPlugin()]) });
    await linkGitHubMember(getAppContext());
    const conversationId = "local:test:live-annotations";
    await getAppContext().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: 1,
      source: "internal",
      title: "Pull request with screenshots",
      visibility: "public",
    });
    // Junior saved the pull request when it opened it.
    await createPluginAnnotations({
      conversationId,
      db: getAppContext().sql.db(),
      plugin: "github",
    }).upsert({
      kind: "object",
      objectType: "code_change",
      key: "getsentry/junior#35",
      // A card never shows the stored label. GitHub makes it.
      title: "Draft title",
      url: `${GITHUB_REPO}/pull/35`,
    });

    const alice = await signedInViewer(getAppContext(), "alice@example.com");
    const outbound = recordOutboundRequests();
    try {
      // Nothing holds the object yet, so the page shows the stored title
      // and the link, and asks GitHub nothing.
      const unknown = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: alice,
        },
      );
      expect(unknown?.annotations).toEqual([
        {
          createdAt: expect.any(String),
          key: "getsentry/junior#35",
          kind: "object",
          label: "getsentry/junior#35",
          objectType: "code_change",
          plugin: "github",
          title: "Draft title",
          updatedAt: expect.any(String),
          url: `${GITHUB_REPO}/pull/35`,
        },
      ]);
      expect(outbound.urls).toEqual([]);

      // A live read keeps the object, as a webhook does.
      await readLiveCards(getAppContext(), alice, [`${GITHUB_REPO}/pull/35`]);
      outbound.urls.length = 0;
      const member = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: alice,
        },
      );
      expect(outbound.urls).toEqual([]);
      expect(member?.annotations).toEqual([
        expect.objectContaining({
          key: "getsentry/junior#35",
          kind: "object",
          label: "getsentry/junior#35",
          plugin: "github",
          status: "merged",
          title: "Show screenshots on cards",
        }),
      ]);
      expect(member?.sidebarAnnotations).toEqual([
        expect.objectContaining({
          status: "merged",
          title: "Show screenshots on cards",
        }),
      ]);
      // The live card names its description images by Junior image paths.
      const [image] = member?.annotations?.[0]?.previewImages ?? [];
      const id = image?.src.match(/^\/api\/images\/([^?]+)\?w=320$/)?.[1];
      expect(image?.srcSet).toBe(
        `${image?.src} 1x, /api/images/${id}?w=640 2x`,
      );
      // The browser gets a signed id, never the address of the image.
      expect(JSON.stringify(image)).not.toContain("user-attachments");
      expect(id && decodeImageId(getAppContext(), id)).toEqual({
        ref: encodeObjectImageRef({
          key: "getsentry/junior#35",
          url: attachment,
        }),
        source: "github",
      });

      // A reader without access to the repository sees the stored object
      // too, because they can read the Conversation.
      const outsider = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: await signedInViewer(getAppContext(), "bob@example.com"),
        },
      );
      expect(outsider?.annotations).toEqual([
        expect.objectContaining({
          kind: "object",
          status: "merged",
          title: "Show screenshots on cards",
        }),
      ]);
      expect(outbound.urls).toEqual([]);
    } finally {
      outbound.stop();
      vi.unstubAllEnvs();
    }
  });

  it("shows a Sentry issue that the plugin cache holds, and reads no provider", async () => {
    installTestAppContext();
    vi.stubEnv("SENTRY_READ_TOKEN", "org-read-token");
    const issueUrl = "https://sentry.sentry.io/issues/4567/";
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/sentry/", () =>
        HttpResponse.json({
          links: { regionUrl: "https://us.sentry.io" },
          slug: "sentry",
        }),
      ),
      http.get(
        "https://us.sentry.io/api/0/organizations/sentry/issues/4567/",
        () =>
          HttpResponse.json({
            id: "4567",
            project: { slug: "junior" },
            shortId: "JUNIOR-3ZK",
            status: "resolved",
            title: "TypeError: cart.total is undefined",
          }),
      ),
    );
    await createApp({ plugins: defineJuniorPlugins([sentryPlugin()]) });
    const conversationId = "local:test:sentry-annotations";
    await getAppContext().stores.conversations.recordActivity({
      destination: { platform: "local" as const, conversationId },
      conversationId,
      nowMs: 1,
      source: "internal",
      title: "Checkout crash",
      visibility: "public",
    });
    await createPluginAnnotations({
      conversationId,
      db: getAppContext().sql.db(),
      plugin: "sentry",
    }).upsert({
      kind: "object",
      objectType: "task",
      key: "sentry/4567",
      title: "Stored title",
      url: issueUrl,
    });
    const alice = await signedInViewer(getAppContext(), "alice@example.com");
    await createUserTokenStore(getAppContext()).set(alice.id, "sentry", {
      accessToken: "alice-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "alice-refresh",
      scope:
        "alerts:write event:write member:read org:read project:releases project:write team:write",
    });
    const outbound = recordOutboundRequests();
    try {
      // Nothing holds the issue yet, so the page shows the stored title.
      const unknown = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: alice,
        },
      );
      expect(unknown?.annotations).toEqual([
        expect.objectContaining({ kind: "object", title: "Stored title" }),
      ]);
      expect(outbound.urls).toEqual([]);

      await readLiveCards(getAppContext(), alice, [issueUrl]);
      outbound.urls.length = 0;
      const cached = [
        expect.objectContaining({
          label: "JUNIOR-3ZK",
          status: "resolved",
          title: "TypeError: cart.total is undefined",
        }),
      ];
      // A reader without a Sentry account sees the cached issue too.
      const bob = await signedInViewer(getAppContext(), "bob@example.com");
      const outsider = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: bob,
        },
      );
      expect(outsider?.annotations).toEqual(cached);
      // After the entry's five minutes, the page shows the last good issue.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 301_000);
      const later = await readConversationDetail(
        getAppContext(),
        conversationId,
        {
          viewer: bob,
        },
      );
      expect(later?.annotations).toEqual(cached);
      expect(outbound.urls).toEqual([]);
    } finally {
      vi.useRealTimers();
      outbound.stop();
      vi.unstubAllEnvs();
    }
  });

  it("refreshes an open page when the provider changes an annotated object, and only then", async () => {
    // createApp installs its plugins; the next test starts without them.
    installTestAppContext();
    stubGitHubApp();
    mswServer.use(
      http.get(`${GITHUB_API}/pulls/36`, () =>
        HttpResponse.json(pullRequest(36)),
      ),
    );
    const { app: github } = await createGitHubApp();
    const { poll, annotation } = await annotatedPullRequestPage(36);

    try {
      const open = await poll("none");
      expect((await annotation(open)).status).toBe("open");
      const openEtag = open.headers.get(CONVERSATION_DETAIL_VERSION_HEADER)!;
      const openVersion = open.headers.get(CONVERSATION_VERSION_HEADER);
      expect((await poll(openEtag)).status).toBe(304);

      const merged = pullRequest(36, {
        closed_at: "2026-01-02T04:00:00Z",
        merged: true,
        merged_at: "2026-01-02T04:00:00Z",
        state: "closed",
        updated_at: "2026-01-02T04:00:00Z",
      });
      await sendGitHubWebhook(github, "pull_request", {
        action: "closed",
        pull_request: merged,
      });
      // The merge writes no Annotation, but the page's version moves, so
      // an open page and the versions poll read the live card again.
      const refreshed = await poll(openEtag);
      expect(refreshed.status).toBe(200);
      expect(refreshed.headers.get(CONVERSATION_VERSION_HEADER)).not.toBe(
        openVersion,
      );
      expect((await annotation(refreshed)).status).toBe("merged");

      // A redelivery changes nothing, so the page stays as it is.
      const mergedEtag = refreshed.headers.get(
        CONVERSATION_DETAIL_VERSION_HEADER,
      )!;
      await sendGitHubWebhook(github, "pull_request", {
        action: "closed",
        pull_request: merged,
      });
      expect((await poll(mergedEtag)).status).toBe(304);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refreshes an open page when a check event and its patch change the checks", async () => {
    // createApp installs its plugins; the next test starts without them.
    installTestAppContext();
    stubGitHubApp();
    mswServer.use(
      http.get(`${GITHUB_API}/pulls/37`, () =>
        HttpResponse.json(pullRequest(37)),
      ),
    );
    stubGraphql({
      patches: [
        [
          {
            commits: checkRuns({ SUCCESS: 3 }),
            headRefOid: "aaa111",
            mergeable: "MERGEABLE",
            number: 37,
            updatedAt: T0,
          },
        ],
      ],
    });
    const tasks = createPluginTaskQueueTestAdapter();
    const { app: github } = await createGitHubApp(tasks);
    const { poll, annotation } = await annotatedPullRequestPage(37);

    try {
      const open = await poll("none");
      const openEtag = open.headers.get(CONVERSATION_DETAIL_VERSION_HEADER)!;
      expect((await poll(openEtag)).status).toBe(304);

      // A check event marks the checks pending, and the page reads that.
      await sendGitHubWebhook(github, "check_suite", {
        action: "completed",
        check_suite: {
          conclusion: "success",
          head_branch: "feat/object-cache",
          head_sha: "aaa111",
          id: 7001,
          pull_requests: [{ id: 37000, number: 37 }],
          status: "completed",
        },
      });
      const pending = await poll(openEtag);
      expect(pending.status).toBe(200);
      expect((await annotation(pending)).facts).toMatchObject({
        checks: "pending",
      });

      // Its patch counts the checks, and the page reads the counts.
      const pendingEtag = pending.headers.get(
        CONVERSATION_DETAIL_VERSION_HEADER,
      )!;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 60_000);
      await tasks.deliver();
      vi.useRealTimers();
      const counted = await poll(pendingEtag);
      expect(counted.status).toBe(200);
      expect((await annotation(counted)).facts).toMatchObject({
        checks: { failed: 0, passed: 3, pending: 0 },
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});

// A public Conversation that annotates pull request `number`, and a poll
// of its detail page as a GitHub-linked viewer whose access is cached.
async function annotatedPullRequestPage(number: number) {
  await linkGitHubMember(getAppContext());
  const conversationId = `local:test:provider-change-${number}`;
  await getAppContext().stores.conversations.recordActivity({
    destination: { platform: "local" as const, conversationId },
    conversationId,
    nowMs: 1,
    source: "internal",
    title: "Pull request that changes",
    visibility: "public",
  });
  await createPluginAnnotations({
    conversationId,
    db: getAppContext().sql.db(),
    plugin: "github",
  }).upsert({
    kind: "object",
    objectType: "code_change",
    key: `getsentry/junior#${number}`,
    subject: { id: String(number * 1000), kind: "pull_request" },
    title: "Cache GitHub objects",
    url: `${GITHUB_REPO}/pull/${number}`,
  });
  const viewer = await signedInViewer(getAppContext(), "alice@example.com");
  // A live read, such as an Attach, caches her access and the object.
  await readLiveCards(getAppContext(), viewer, [
    `${GITHUB_REPO}/pull/${number}`,
  ]);
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app: getAppContext() }));
  return {
    poll: (etag: string) =>
      api.request(`http://localhost/api/conversations/${conversationId}`, {
        headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: etag },
      }),
    annotation: async (response: Response) =>
      conversationDetailReportSchema.parse(await response.json())
        .annotations?.[0] as { facts?: unknown; status?: string },
  };
}
