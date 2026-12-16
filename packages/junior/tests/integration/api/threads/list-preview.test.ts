import { describe, expect, test } from "vitest";
import { createJuniorApi } from "@/api";
import { threadFeedSchema } from "@/api/schema";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation list API activity preview", () => {
  test("cuts long messages without splitting a mention or a character", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    try {
      await migrateSchema(fixture.sql);
      const store = createSqlStore(fixture.sql, testApp().state);
      const messages = {
        "slack:C123:long": "words ".repeat(5_000),
        "slack:C123:mention": `${"a".repeat(390)}<@UPARTICIPANT1> rest`,
        "slack:C123:prose": `x < y ${"words ".repeat(100)}`,
        "slack:C123:emoji": `${"b".repeat(398)}😀 rest`,
      };
      for (const [index, [conversationId, text]] of Object.entries(
        messages,
      ).entries()) {
        await store.recordActivity({
          conversationId,
          nowMs: Date.now(),
          destination: { platform: "slack", teamId: "T123", channelId: "C123" },
          visibility: "public",
        });
        await testApp().stores.events.append(conversationId, [
          {
            createdAtMs: 1_000 + index,
            data: {
              messageId: `message-${index}`,
              role: "assistant",
              text,
              type: "message",
            },
          },
        ]);
      }

      const response = await createJuniorApi({ app: testApp() }).request(
        "http://localhost/api/threads",
      );
      expect(response.status).toBe(200);
      const previews = new Map(
        threadFeedSchema
          .parse(await response.json())
          .threads.map((item) => [item.threadId, item.activityPreview]),
      );

      expect(previews.get("slack:C123:long")?.text).toBe(
        `${"words ".repeat(66).trimEnd()}…`,
      );
      expect(previews.get("slack:C123:mention")?.text).toBe(
        `${"a".repeat(390)}…`,
      );
      expect(previews.get("slack:C123:prose")?.text).toBe(
        `x < y ${"words ".repeat(65).trimEnd()}…`,
      );
      expect(previews.get("slack:C123:emoji")?.text).toBe(
        `${"b".repeat(398)}…`,
      );
    } finally {
      await fixture.close();
    }
  });
});
