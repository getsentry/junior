import { describe, expect, test } from "vitest";
import { createJuniorApi } from "@/api";
import { CONTENT_VERSION_HEADER, threadFeedSchema } from "@/api/schema";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { storeThreadMetadataFixture } from "../../../fixtures/thread-metadata";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation list API page versions", () => {
  test("answers an unchanged page with 304 and no body", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    try {
      await migrateSchema(fixture.sql);
      const conversationId = "slack:C123:versioned";
      await createSqlStore(fixture.sql, testApp().state).recordActivity({
        conversationId,
        nowMs: Date.now(),
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        visibility: "public",
      });
      const app = createJuniorApi({ app: testApp() });
      const read = (search: string, version?: string) =>
        app.request(`http://localhost/api/conversations${search}`, {
          headers: version ? { [CONTENT_VERSION_HEADER]: version } : {},
        });

      const first = await read("");
      const version = first.headers.get(CONTENT_VERSION_HEADER)!;
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("private, no-store");
      expect(threadFeedSchema.parse(await first.json()).conversations).toEqual([
        expect.objectContaining({ conversationId }),
      ]);

      const unchanged = await read("", version);
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
      expect(unchanged.headers.get(CONTENT_VERSION_HEADER)).toBe(version);
      expect(unchanged.headers.get("cache-control")).toBe("private, no-store");

      // Another query is another page, with its own version.
      const archived = await read("?status=archived", version);
      expect(archived.status).toBe(200);
      expect(
        threadFeedSchema.parse(await archived.json()).conversations,
      ).toEqual([]);

      await storeThreadMetadataFixture(fixture.sql.db(), {
        conversationId,
        summary: "The plan changed.",
      });
      const changed = await read("", version);
      expect(changed.status).toBe(200);
      expect(changed.headers.get(CONTENT_VERSION_HEADER)).not.toBe(version);
      expect(
        threadFeedSchema.parse(await changed.json()).conversations,
      ).toEqual([
        expect.objectContaining({
          conversationId,
          summary: "The plan changed.",
        }),
      ]);
    } finally {
      await fixture.close();
    }
  });
});
