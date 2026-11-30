import { http, HttpResponse } from "msw";
import { githubPlugin } from "@sentry/junior-github";
import { afterAll, describe, expect, test, vi } from "vitest";
import { readConversationFeedFromSql } from "@/api/conversations/list";
import { createApp, defineJuniorPlugins } from "@/app";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import { closeDb } from "@/chat/db";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { juniorConversationParticipants } from "@/db/schema";
import {
  GITHUB_API,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  stubGitHubApp,
} from "../../../fixtures/github-objects";
import {
  readLiveCards,
  recordOutboundRequests,
} from "../../../fixtures/object-cards";
import { patchConfig } from "../../../fixtures/config";
import { measureRedis } from "../../../fixtures/redis-budget";
import { measureSql } from "../../../fixtures/sql-budget";
import { signedInViewer } from "../../../fixtures/user";
import { mswServer } from "../../../msw/server";
import { getAppContext } from "@/app/context";

// Chat config reads the state adapter when it loads, so set it first. CI
// runs Redis at REDIS_URL. Locally, compose.yaml runs it on port 6382.
const previousEnv = vi.hoisted(() => {
  const previous = {
    JUNIOR_STATE_ADAPTER: process.env["JUNIOR_STATE_ADAPTER"],
    REDIS_URL: process.env["REDIS_URL"],
    JUNIOR_STATE_KEY_PREFIX: process.env["JUNIOR_STATE_KEY_PREFIX"],
  };
  process.env["JUNIOR_STATE_ADAPTER"] = "redis";
  process.env["REDIS_URL"] =
    process.env["REDIS_URL"]?.trim() || "redis://localhost:6382";
  process.env["JUNIOR_STATE_KEY_PREFIX"] = `junior_test_${crypto.randomUUID()}`;
  return previous;
});

// Later files in the same worker must not run on this file's Redis state.
// Each test's app context closes its own Redis client.
afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("conversation list card reads", () => {
  test("reads the cached objects of a page in the same Redis and SQL calls for any number of rows", async () => {
    stubGitHubApp();
    mswServer.use(
      http.get(`${GITHUB_API}/pulls/:number`, ({ params }) =>
        HttpResponse.json(
          pullRequest(Number(params["number"]), {
            title: `feat(feed): Card ${String(params["number"])}`,
          }),
        ),
      ),
      // The repository has no release config, so cards use the default
      // change types.
      http.get(
        `${GITHUB_API}/contents/.github/release.yml`,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    try {
      await createApp({ plugins: defineJuniorPlugins([githubPlugin()]) });
      await linkGitHubMember();
      const alice = await signedInViewer("alice@example.com");
      const store = getAppContext().stores.conversations;
      const urlOf = (index: number) => `${GITHUB_REPO}/pull/${index + 100}`;
      let rows = 0;
      const addRows = async (count: number) => {
        for (let index = rows; index < rows + count; index += 1) {
          const conversationId = `slack:C123:card-${index}`;
          await store.recordActivity({
            conversationId,
            destination: {
              channelId: "C123",
              platform: "slack",
              teamId: "T123",
            },
            nowMs: Date.now(),
            source: "slack",
            title: `Row ${index}`,
            visibility: "public",
          });
          await getAppContext()
            .sql.db()
            .insert(juniorConversationParticipants)
            .values({
              lastMessageAt: new Date(),
              rootConversationId: conversationId,
              userId: alice.id,
            });
          await createPluginAnnotations({
            conversationId,
            db: getAppContext().sql.db(),
            plugin: "github",
          }).upsert({
            kind: "object",
            objectType: "code_change",
            key: `getsentry/junior#${index + 100}`,
            title: "Stored title",
            url: urlOf(index),
          });
        }
        rows += count;
        // A live read keeps each object, as a webhook does.
        await readLiveCards(
          alice,
          Array.from({ length: rows }, (_, index) => urlOf(index)),
        );
      };

      const readPage = async () => {
        // The first read of a page also fills the feed's own caches.
        await readConversationFeedFromSql(getAppContext(), { viewer: alice });
        const outbound = recordOutboundRequests();
        const {
          commands,
          result: { result, sql },
        } = await measureRedis(() =>
          measureSql(() =>
            readConversationFeedFromSql(getAppContext(), { viewer: alice }),
          ),
        );
        outbound.stop();
        expect(outbound.urls).toEqual([]);
        expect(
          result.conversations.map((row) => row.sidebarAnnotations),
        ).toEqual(
          Array.from({ length: rows }, (_, index) => [
            {
              key: `getsentry/junior#${index + 100}`,
              label: "junior",
              objectType: "code_change",
              status: "open",
              title: `feat(feed): Card ${index + 100}`,
              url: urlOf(index),
            },
          ]).reverse(),
        );
        return { redis: commands.length, sql: sql.statements };
      };

      await addRows(2);
      const small = await readPage();
      await addRows(6);
      const large = await readPage();
      expect(large).toEqual(small);
    } finally {
      vi.unstubAllEnvs();
      await closeDb();
    }
  });

  test("reads the Conversation cards of a page that has no kept cards in the same SQL statements for any number of rows", async () => {
    try {
      await createApp();
      patchConfig({ dashboard: { baseURL: "https://junior.example.com" } });
      const store = getAppContext().stores.conversations;
      // Kept cards belong to one viewer, so a new viewer has none.
      const readPage = async (count: number, email: string) => {
        const viewer = await signedInViewer(email);
        const ids = Array.from(
          { length: count },
          (_, index) => `slack:C123:${email}-${index}`,
        );
        for (const conversationId of ids) {
          await store.recordActivity({
            conversationId,
            destination: {
              channelId: "C123",
              platform: "slack",
              teamId: "T123",
            },
            nowMs: Date.now(),
            source: "slack",
            title: `Row ${conversationId}`,
            visibility: "public",
          });
          await getAppContext()
            .sql.db()
            .insert(juniorConversationParticipants)
            .values({
              lastMessageAt: new Date(),
              rootConversationId: conversationId,
              userId: viewer.id,
            });
          await createPluginAnnotations({
            conversationId,
            db: getAppContext().sql.db(),
            plugin: "junior",
          }).upsert({
            kind: "object",
            objectType: "conversation",
            key: conversationId,
            title: "Stored title",
            url:
              getDashboardConversationLink(getAppContext(), conversationId) ??
              "",
          });
        }
        const {
          result: { conversations },
          sql,
        } = await measureSql(() =>
          readConversationFeedFromSql(getAppContext(), { viewer }),
        );
        expect(
          conversations.map((row) => row.sidebarAnnotations?.[0]?.label),
        ).toEqual(ids.map((id) => `Row ${id}`).reverse());
        return sql.statements;
      };

      expect(await readPage(8, "bob@example.com")).toBe(
        await readPage(2, "carol@example.com"),
      );
    } finally {
      await closeDb();
    }
  });
});
