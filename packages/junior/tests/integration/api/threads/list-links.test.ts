import { describe, expect, test } from "vitest";
import { createJuniorApi } from "@/api";
import { threadFeedSchema } from "@/api/schema";
import { purgeThread } from "@/threads/retention";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { patchConfig } from "../../../fixtures/config";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation list API links", () => {
  test("lists the newest distinct links only where private content is visible", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    try {
      await migrateSchema(fixture.sql);
      const store = createSqlStore(fixture.sql, configured.state);
      const publicId = "slack:C123:links";
      const privateId = "slack:D123:links";
      for (const [conversationId, channelId, visibility] of [
        [publicId, "C123", "public"],
        [privateId, "D123", "private"],
      ] as const) {
        await store.recordActivity({
          conversationId,
          nowMs: Date.now(),
          destination: { platform: "slack", teamId: "T123", channelId },
          visibility,
        });
      }
      const messages: Array<[string, "user" | "assistant", string, boolean?]> =
        [
          [publicId, "user", "Start from https://old.example/one."],
          [
            publicId,
            "assistant",
            "Opened [the fix](https://github.com/getsentry/junior/pull/7). See https://example.com/a.",
          ],
          [publicId, "user", "Lunch? https://ambient.example/menu", false],
          [
            publicId,
            "assistant",
            `Mail mailto:dev@example.com, read <https://example.com/b|the notes>, go back to https://junior.example.com/conversations/${encodeURIComponent(publicId)}, compare https://other.example.com/conversations/${encodeURIComponent(publicId)}, and see https://example.com/a again.`,
          ],
          [privateId, "assistant", "Secret plan: https://private.example/plan"],
        ];
      for (const [
        index,
        [conversationId, role, text, mention],
      ] of messages.entries()) {
        await configured.stores.events.append(conversationId, [
          {
            createdAtMs: 1_000 + index,
            data: {
              messageId: `message-${index}`,
              role,
              text,
              type: "message",
              ...(mention === false
                ? { meta: { explicitMention: false } }
                : undefined),
            },
          },
        ]);
      }

      const plain = threadFeedSchema.parse(
        await (
          await createJuniorApi({ app: configured }).request(
            "http://localhost/api/threads",
          )
        ).json(),
      );
      expect(plain.threads.some((item) => item.links)).toBe(false);

      const response = await createJuniorApi({ app: configured }).request(
        "http://localhost/api/threads?include=links",
      );
      expect(response.status).toBe(200);
      const conversations = new Map(
        threadFeedSchema
          .parse(await response.json())
          .threads.map((item) => [item.threadId, item]),
      );

      expect(conversations.get(publicId)?.links).toEqual([
        "https://example.com/b",
        `https://other.example.com/conversations/${encodeURIComponent(publicId)}`,
        "https://example.com/a",
      ]);
      expect(conversations.get(privateId)).toBeDefined();
      expect(conversations.get(privateId)?.links).toBeUndefined();

      await purgeThread(configured, publicId);
      expect(
        await fixture.sql.query(
          `SELECT 1 FROM junior_message_attachments WHERE conversation_id = $1`,
          [publicId],
        ),
      ).toEqual([]);
      expect(
        await fixture.sql.query(
          `SELECT 1 FROM junior_attachments
           WHERE conversation_id = $1 AND delete_requested_at IS NULL`,
          [publicId],
        ),
      ).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});
