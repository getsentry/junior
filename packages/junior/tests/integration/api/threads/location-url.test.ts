import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { saveSlackTeamDomain } from "@/chat/slack/team-domain";
import { readThreadFeedFromSql } from "@/threads/list";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { juniorThreads } from "@/db/schema";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation Location URL", () => {
  test("returns a link for a viewable Slack Location", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    const threadId = "slack:C123:location-url";
    const locationUrl =
      "https://example.slack.com/archives/C123/p1700000000000100?thread_ts=1700000000.000100&cid=C123";
    try {
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        threadId,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: "C123",
        },
        nowMs: 1_000,
        sessionSource: {
          kind: "slack",
          visibility: "public",
          teamId: "T123",
          channelId: "C123",
          threadTs: "1700000000.000100",
        },
        source: "slack",
        visibility: "public",
      });
      await fixture.sql
        .db()
        .update(juniorThreads)
        .set({ sessionSource: null })
        .where(eq(juniorThreads.threadId, threadId));

      const [unsaved] = (await readThreadFeedFromSql(testApp())).threads;
      expect(unsaved).toMatchObject({ threadId });
      expect(unsaved).not.toHaveProperty("locationUrl");
      await saveSlackTeamDomain(testApp(), "T123");

      await expect(readThreadFeedFromSql(testApp())).resolves.toMatchObject({
        threads: [
          expect.objectContaining({
            threadId,
            locationUrl,
          }),
        ],
      });

      await fixture.sql
        .db()
        .update(juniorThreads)
        .set({
          location: {
            id: "slack:T123:C123",
            provider: "slack",
            teamId: "T123",
            channelId: "C123",
          },
          sessionSource: {
            kind: "slack",
            visibility: "public",
            teamId: "T123",
            channelId: "C123",
            threadTs: "1700000000.000100",
          },
        })
        .where(eq(juniorThreads.threadId, threadId));

      await expect(readThreadFeedFromSql(testApp())).resolves.toMatchObject({
        threads: [
          expect.objectContaining({
            threadId,
            locationUrl,
          }),
        ],
      });

      await store.recordActivity({
        threadId: "slack:D123:1700000000.000200",
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: "D123",
        },
        nowMs: 2_000,
        sessionSource: {
          kind: "slack",
          visibility: "private",
          teamId: "T123",
          channelId: "D123",
          threadTs: "1700000000.000200",
        },
        source: "slack",
        visibility: "private",
      });
      const privateSummary = (
        await readThreadFeedFromSql(testApp())
      ).threads.find(
        (thread) => thread.threadId === "slack:D123:1700000000.000200",
      );
      expect(privateSummary).toBeDefined();
      expect(privateSummary).not.toHaveProperty("locationUrl");
      expect(privateSummary).toMatchObject({
        channelName: "Direct Message",
        displayTitle: "Direct Message",
      });

      await testApp().state.set("slack-team-domain:T456", "shared", 60_000);
      await store.recordActivity({
        threadId: "slack:C456:1700000000.000300",
        destination: {
          platform: "slack",
          teamId: "T456",
          channelId: "C456",
        },
        nowMs: 3_000,
        sessionSource: {
          kind: "slack",
          visibility: "public",
          teamId: "T456",
          channelId: "C456",
          threadTs: "1700000000.000300",
        },
        source: "slack",
        visibility: "public",
      });
      const sharedSummary = (
        await readThreadFeedFromSql(testApp())
      ).threads.find(
        (thread) => thread.threadId === "slack:C456:1700000000.000300",
      );
      expect(sharedSummary?.locationUrl).toMatch(
        /^https:\/\/shared\.slack\.com\/archives\/C456\//,
      );
    } finally {
      await fixture.close();
    }
  });
});
