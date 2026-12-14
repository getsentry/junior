import { afterEach, describe, expect, test, vi } from "vitest";
import { signedInJuniorApi } from "../../fixtures/viewer-api";
import { statsReportSchema } from "@/api/schema";
import { migrateSchema } from "@/threads/sql/migrations";
import { incrementStat } from "@/stats";
import { getStatsOperation } from "@/api/system/operations";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { context, execute } from "../../fixtures/event-automations";
import { linkSlackUser } from "../../fixtures/slack-user";
import { createConfiguredJuniorSqlFixture } from "../../fixtures/sql";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("stats API", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("increments and serves daily namespaced counters", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    try {
      await migrateSchema(fixture.sql);
      await incrementStat(testApp(), {
        namespace: "junior",
        metric: "skill_load",
        name: "junior-qa",
      });
      await incrementStat(testApp(), {
        namespace: "junior",
        metric: "skill_load",
        name: "junior-qa",
      });
      await incrementStat(
        testApp(),
        {
          namespace: "github",
          metric: "skill_load",
          name: "review-pr",
        },
        { nowMs: Date.parse("2026-07-27T23:00:00.000Z") },
      );

      const response = await (
        await signedInJuniorApi(testApp(), "viewer@example.com")
      ).request("http://localhost/api/stats");
      expect(response.status).toBe(200);
      const report = statsReportSchema.parse(await response.json());

      expect(report).toMatchObject({
        windowEnd: "2026-07-28",
        windowStart: "2026-04-30",
        stats: [
          {
            count: 1,
            date: "2026-07-27",
            metric: "skill_load",
            name: "review-pr",
            namespace: "github",
          },
          {
            count: 2,
            date: "2026-07-28",
            metric: "skill_load",
            name: "junior-qa",
            namespace: "junior",
          },
        ],
      });

      // The agent tool returns one entry per counter, as the requester.
      await linkSlackUser(testApp(), "viewer@example.com", "UVIEWER");
      const statsTool = (slackUserId: string) =>
        createAgentOperationTool(
          getStatsOperation,
          context(testApp(), slackUserId, "C123", "public", undefined, "T123"),
        );
      expect(await execute(statsTool("UVIEWER"), {})).toEqual({
        window_start: "2026-04-30",
        window_end: "2026-07-28",
        counters: [
          {
            namespace: "github",
            metric: "skill_load",
            name: "review-pr",
            total: 1,
            by_date: { "2026-07-27": 1 },
          },
          {
            namespace: "junior",
            metric: "skill_load",
            name: "junior-qa",
            total: 2,
            by_date: { "2026-07-28": 2 },
          },
        ],
      });
      // REST needs a signed-in User, so a person with none reads nothing.
      await expect(execute(statsTool("UNOBODY"), {})).rejects.toBeInstanceOf(
        ToolInputError,
      );
    } finally {
      await fixture.close();
    }
  });
});
