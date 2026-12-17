import { describe, expect, it } from "vitest";
import { startLocationSlackThread } from "@/threads/sql/location";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { useAppContext } from "../../fixtures/app-context";
import { createJuniorSqlFixture, useDatabase } from "../../fixtures/sql";

useDatabase();
const testApp = useAppContext();

const THREAD_ID = "agent-dispatch:dispatch-1";
const BINDING = {
  threadId: THREAD_ID,
  provider: "slack",
  providerDestinationId: "C123",
  providerTenantId: "T123",
};

describe("Conversation Location thread", () => {
  it("stores the first same-channel post as the Location thread", async () => {
    const fixture = await createJuniorSqlFixture();

    try {
      await migrateSchema(fixture.sql);
      const store = createSqlStore(fixture.sql, testApp().state);
      await store.recordActivity({
        threadId: THREAD_ID,
        destination: { platform: "slack", teamId: "T123", channelId: "C123" },
        nowMs: 1_000,
      });

      await startLocationSlackThread(fixture.sql, {
        ...BINDING,
        providerDestinationId: "D123",
        providerThreadId: "1700000000.000100",
      });
      const before = await store.get({ threadId: THREAD_ID });
      expect(before?.location).toMatchObject({ channelId: "C123" });
      expect(before?.location).not.toHaveProperty("threadTs");

      await startLocationSlackThread(fixture.sql, {
        ...BINDING,
        providerThreadId: "1700000000.000200",
      });
      await startLocationSlackThread(fixture.sql, {
        ...BINDING,
        providerThreadId: "1700000000.000300",
      });
      await expect(store.get({ threadId: THREAD_ID })).resolves.toMatchObject({
        location: { channelId: "C123", threadTs: "1700000000.000200" },
      });
    } finally {
      await fixture.close();
    }
  });
});
