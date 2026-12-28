import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { threadFeedSchema } from "@/api/schema";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import {
  collectAttachmentGarbage,
  readLiveAttachment,
  requestAttachmentDeletion,
  storeAttachment,
} from "@/chat/attachments/store";
import { matchSlackAttachments } from "@/chat/attachments/slack-records";
import { urlAttachmentId } from "@/threads/message-links";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { createConfiguredJuniorSqlFixture } from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const DAY_MS = 24 * 60 * 60 * 1_000;

describe("url Attachments", () => {
  it("stay out of every file reader, and live until purge", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    try {
      await migrateSchema(fixture.sql);
      const threadId = "slack:C123:1700000000.000100";
      const nowMs = Date.now();
      await createSqlStore(fixture.sql, testApp().state).recordActivity({
        threadId,
        nowMs,
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        visibility: "public",
      });
      const storage = createMemoryAttachmentStorage();
      const file = await storeAttachment({
        threadId,
        db: testApp().sql,
        file: {
          data: Buffer.from("chart"),
          filename: "chart.png",
          mimeType: "image/png",
        },
        nowMs,
        storage,
      });
      await storeAttachment({
        threadId,
        db: testApp().sql,
        file: {
          bytes: 5,
          deferred: true,
          filename: "unopened.png",
          mimeType: "image/png",
          source: { id: "F0UNOPENED", provider: "slack" },
        },
        nowMs: nowMs + 1,
        storage,
      });
      await testApp().stores.events.append(threadId, [
        {
          createdAtMs: nowMs,
          data: {
            messageId: "message-1",
            role: "user",
            text: "See https://example.com/plan.",
            type: "message",
          },
        },
      ]);
      const urlId = urlAttachmentId(threadId, "https://example.com/plan");
      const urlRows = () =>
        fixture.sql.query(
          `SELECT id FROM junior_attachments WHERE kind = 'url' AND conversation_id = $1`,
          [threadId],
        );
      const uses = () =>
        fixture.sql.query(
          `SELECT attachment_id FROM junior_message_attachments WHERE conversation_id = $1`,
          [threadId],
        );
      expect(await urlRows()).toEqual([{ id: urlId }]);

      expect(
        await readLiveAttachment({
          attachmentId: urlId,
          threadId,
          db: testApp().sql,
        }),
      ).toBeNull();
      expect(
        await matchSlackAttachments({
          threadId,
          db: testApp().sql,
          providerIds: ["F1"],
        }),
      ).toEqual([]);
      const feed = threadFeedSchema.parse(
        await (
          await createJuniorApi({ app: testApp() }).request(
            "http://localhost/api/threads?include=links,media",
          )
        ).json(),
      );
      expect(feed.threads).toMatchObject([
        {
          threadId,
          links: ["https://example.com/plan"],
          media: [
            { contentType: "image/png", filename: "chart.png", id: file.id },
          ],
        },
      ]);

      const later = nowMs + 31 * DAY_MS;
      await collectAttachmentGarbage({
        db: testApp().sql,
        nowMs: later,
        storage,
      });
      expect(storage.objects.size).toBe(0);
      expect(await urlRows()).toEqual([{ id: urlId }]);

      await requestAttachmentDeletion(testApp().sql, [threadId], later);
      expect(await uses()).toEqual([{ attachment_id: urlId }]);
      await collectAttachmentGarbage({
        db: testApp().sql,
        nowMs: later,
        storage,
      });
      expect(await urlRows()).toEqual([]);
      expect(await uses()).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it("follow message edits, and leave out messages not for Junior and URLs over the limit", async () => {
    const threadId = "slack:C123:1700000000.000200";
    const { events, threads } = testApp().stores;
    await threads.recordActivity({
      threadId,
      nowMs: Date.now(),
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      visibility: "public",
    });
    const entry = (
      type: "message" | "message_updated",
      messageId: string,
      text: string,
      explicitMention?: boolean | "false",
    ) => ({
      createdAtMs: Date.now(),
      data: {
        type,
        messageId,
        role: "user" as const,
        text,
        ...(explicitMention === undefined
          ? undefined
          : { meta: { explicitMention } }),
      },
    });
    const longUrl = `https://long.example/${"a".repeat(2_048)}`;
    await events.append(threadId, [
      entry("message", "edited", "See https://a.example/"),
      entry("message", "unmentioned", "See https://b.example/", false),
      entry("message", "edited-twice", "See https://c.example/", true),
      entry("message", "unmentioned-text", "See https://d.example/", "false"),
      entry(
        "message",
        "long",
        `Paths https://m.example/путь/😀?q=é, not httpx://no or https:// alone, too long ${longUrl}`,
      ),
      entry("message", "edited-away", "See https://n.example/"),
      entry(
        "message",
        "repeated",
        "Twice https://v.example/ and https://v.example/. then https://w.example/a?).",
      ),
    ]);
    await events.append(threadId, [
      entry("message_updated", "edited", "Now https://edited.example/zero"),
      entry(
        "message_updated",
        "edited-twice",
        "Now https://edited.example/first",
        true,
      ),
    ]);
    await events.append(threadId, [
      entry(
        "message_updated",
        "edited-twice",
        "Now https://edited.example/second and https://edited.example/third",
        true,
      ),
      entry("message_updated", "edited-away", "No link"),
    ]);

    expect(
      await testApp().sql.query(
        `SELECT e.payload->>'messageId' AS message, m.position, a.url
         FROM junior_message_attachments m
         JOIN junior_attachments a ON a.id = m.attachment_id
         JOIN junior_thread_events e
           ON e.thread_id = m.conversation_id AND e.seq = m.seq
         WHERE m.conversation_id = $1
         ORDER BY m.seq, m.position`,
        [threadId],
      ),
    ).toEqual([
      { message: "edited", position: 1, url: "https://edited.example/zero" },
      {
        message: "edited-twice",
        position: 1,
        url: "https://edited.example/second",
      },
      {
        message: "edited-twice",
        position: 2,
        url: "https://edited.example/third",
      },
      { message: "long", position: 1, url: "https://m.example/путь/😀?q=é" },
      { message: "repeated", position: 1, url: "https://v.example/" },
      { message: "repeated", position: 3, url: "https://w.example/a" },
    ]);
  });
});
