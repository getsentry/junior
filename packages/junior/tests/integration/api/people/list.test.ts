import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { readPeopleListFromSql } from "@/api/people/list.query";
import { readPeopleProfileFromSql } from "@/api/people/profile.query";
import { actorDirectoryReportSchema } from "@/api/schema";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { createConfiguredJuniorSqlFixture } from "../../../fixtures/sql";
import { expectSqlBudget, measureSql } from "../../../fixtures/sql-budget";
import { createWaitUntilCollector } from "../../../fixtures/wait-until";
import { seedDashboardScale } from "../../../fixtures/dashboard-scale";
import { readPersonalSpendFromSql } from "@/api/people/spend.query";
import {
  recordTurnFailure,
  recordTurnStart,
} from "../../../fixtures/turn-start";
import { recordTurn, seedPeople, turnActorIdentityId } from "./fixture";
import { useAppContext } from "../../../fixtures/app-context";
import { signedInViewer } from "../../../fixtures/user";

const testApp = useAppContext();

describe("people list API", () => {
  test("serves a cached list and refreshes it once when stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const background = createWaitUntilCollector();
    // The viewer is resolved after the schema exists.
    let viewer: User | undefined;
    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      if (viewer) context.set("viewer", viewer);
      await next();
    });
    api.route(
      "/",
      createJuniorApi({ app: testApp(), waitUntil: background.fn }),
    );
    const readPeople = async () => {
      const response = await api.request("http://localhost/api/people");
      expect(response.status).toBe(200);
      return actorDirectoryReportSchema.parse(await response.json());
    };

    try {
      await migrateSchema(fixture.sql);
      viewer = await signedInViewer(testApp(), "reader@example.com");
      // Concurrent requests with no cached list read it once between them.
      const uncached = await measureSql(() =>
        Promise.all([readPeople(), readPeople()]),
      );
      expect(uncached.sql.statements).toBe(4);
      const [first, second] = uncached.result;
      expect(first.people).toEqual([]);
      expect(second).toEqual(first);

      await seedPeople(testApp(), fixture);
      vi.setSystemTime(new Date("2026-06-15T12:14:00.000Z"));
      const fresh = await measureSql(readPeople);
      expect(fresh.sql.statements).toBe(0);
      expect(fresh.result).toEqual(first);
      expect(background.pendingCount()).toBe(0);

      // A list from days ago is still served at once. Concurrent requests
      // start one refresh between them.
      vi.setSystemTime(new Date("2026-06-18T09:00:00.000Z"));
      const stale = await measureSql(async () => {
        const reports = await Promise.all([readPeople(), readPeople()]);
        expect(background.pendingCount()).toBe(2);
        await background.flush();
        return reports;
      });
      expect(stale.result).toEqual([first, first]);
      expect(stale.sql.statements).toBe(4);

      const refreshed = await readPeople();
      expect(refreshed.people.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  test("lists people by shared verified actor identity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    try {
      await seedPeople(testApp(), fixture);
      const store = createSqlStore(fixture.sql, testApp().state);
      const aliceActor = {
        email: "alice@example.com",
        fullName: "Alice Example",
        platform: "slack",
        slackUserId: "U1",
        teamId: "T1",
      } as const;
      const bobActor = {
        email: "bob@example.com",
        fullName: "Bob Example",
        platform: "slack",
        slackUserId: "U2",
        teamId: "T1",
      } as const;
      await store.recordActivity({
        actor: aliceActor,
        conversationId: "slack:C1:duplicate-day",
        destination: {
          channelId: "C1",
          platform: "slack",
          teamId: "T1",
        },
        nowMs: Date.parse("2026-06-12T12:00:00.000Z"),
        source: "slack",
      });
      await store.recordActivity({
        actor: bobActor,
        conversationId: "slack:C2:shared-day",
        destination: {
          channelId: "C2",
          platform: "slack",
          teamId: "T1",
        },
        nowMs: Date.parse("2026-06-12T12:30:00.000Z"),
        source: "slack",
      });
      // Dana's last Turn is older than every range.
      const danaActor = {
        email: "dana@example.com",
        fullName: "Dana Example",
        platform: "slack",
        slackUserId: "UDANA",
        teamId: "T1",
      } as const;
      await store.recordActivity({
        actor: danaActor,
        conversationId: "slack:C3:dormant",
        destination: {
          channelId: "C3",
          platform: "slack",
          teamId: "T1",
        },
        nowMs: Date.parse("2026-01-05T09:00:00.000Z"),
        source: "slack",
      });
      for (const [conversationId, actor, at] of [
        ["slack:C1:duplicate-day", aliceActor, "2026-06-12T12:00:00.000Z"],
        ["slack:C2:shared-day", bobActor, "2026-06-12T12:30:00.000Z"],
        ["slack:C3:dormant", danaActor, "2026-01-05T09:00:00.000Z"],
        ["slack:C3:dormant", danaActor, "2026-02-20T09:00:00.000Z"],
      ] as const) {
        await recordTurn(testApp(), fixture, {
          actor,
          atMs: Date.parse(at),
          conversationId,
          runId: `turn-${conversationId}-${at}`,
        });
      }

      // One round of bounded reads, whatever the history length.
      await seedDashboardScale(testApp());
      const report = await expectSqlBudget(
        () => readPeopleListFromSql(testApp().sql.db()),
        {
          statements: 4,
          serialRounds: 1,
        },
      );

      expect(report.people.map((person) => person.actor.email)).toEqual([
        "bob@example.com",
        "alice@example.com",
        "later@example.com",
        "dana@example.com",
      ]);
      const alice = report.people.find(
        (person) => person.actor.email === "alice@example.com",
      );
      expect(alice).toMatchObject({
        actor: {
          email: "alice@example.com",
          fullName: "Alice Example",
        },
      });
      expect(alice?.windows[90]).toMatchObject({
        conversations: 3,
        costUsd: 0.42,
        durationMs: 1_500,
        priorCostUsd: 0,
      });
      expect(alice?.windows[7]).toMatchObject({
        conversations: 3,
        costUsd: 0.42,
        durationMs: 1_500,
      });
      expect(alice?.windows[1]).toMatchObject({
        conversations: 0,
        costUsd: 0,
        durationMs: 0,
        priorCostUsd: 0,
      });
      // The list keeps a person with no Turn in any range, with their
      // all-time Turn range.
      expect(
        report.people.find(
          (person) => person.actor.email === "dana@example.com",
        ),
      ).toEqual({
        actor: {
          email: "dana@example.com",
          fullName: "Dana Example",
          slackUserId: "UDANA",
        },
        firstSeenAt: "2026-01-05T09:00:00.000Z",
        lastSeenAt: "2026-02-20T09:00:00.000Z",
        windows: Object.fromEntries(
          [1, 7, 30, 90].map((range) => [
            range,
            { conversations: 0, costUsd: 0, durationMs: 0, priorCostUsd: 0 },
          ]),
        ),
      });
      expect(
        report.people.some(
          (person) => person.actor.email === "untrusted@example.com",
        ),
      ).toBe(false);
      expect(report.activityDays).toHaveLength(90);
      expect(report.activityHours).toHaveLength(7 * 24);
      expect(report.activitySixHours).toHaveLength(7 * 4);
      expect(
        report.activityDays.find((day) => day.date === "2026-06-12"),
      ).toEqual({
        activePeople: 2,
        conversations: 3,
        date: "2026-06-12",
      });
      expect(report.windowStart).toBe("2026-03-18T00:00:00.000Z");
      expect(report.windowEnd).toBe("2026-06-15T00:00:00.000Z");
      expect(report.source).toBe("conversation_index");
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  test("attributes Turn spend to the Turn Actor", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(testApp());

    try {
      await migrateSchema(fixture.sql);
      const store = createSqlStore(fixture.sql, testApp().state);
      const ana = {
        email: "ana@example.com",
        fullName: "Ana Example",
        platform: "slack",
        slackUserId: "UANA",
        teamId: "T1",
      } as const;
      const ben = {
        email: "ben@example.com",
        fullName: "Ben Example",
        platform: "slack",
        slackUserId: "UBEN",
        teamId: "T1",
      } as const;
      const conversationId = "slack:C1:shared";
      // Ana starts the Conversation. Ben runs a later Turn in it.
      await store.recordActivity({
        actor: ana,
        conversationId,
        destination: { channelId: "C1", platform: "slack", teamId: "T1" },
        nowMs: Date.parse("2026-06-14T10:00:00.000Z"),
        source: "slack",
      });
      for (const [turnId, actor, costUsd, atMs] of [
        ["ana-turn", ana, 0.1, Date.parse("2026-06-14T10:00:00.000Z")],
        ["ben-turn", ben, 0.3, Date.parse("2026-06-14T11:00:00.000Z")],
      ] as const) {
        await store.recordExecution({
          actorIdentityId: await turnActorIdentityId(testApp(), fixture, actor),
          conversationId,
          createdAtMs: atMs,
          execution: { runId: turnId, status: "idle", updatedAtMs: atMs },
          lastActivityAtMs: atMs,
          metrics: { durationMs: 1_000, usage: { cost: { total: costUsd } } },
          updatedAtMs: atMs,
        });
      }

      const report = await readPeopleListFromSql(testApp().sql.db());
      const person = (email: string) =>
        report.people.find((entry) => entry.actor.email === email);
      expect(person("ana@example.com")).toMatchObject({
        windows: { 7: { conversations: 1, costUsd: 0.1, durationMs: 1_000 } },
      });
      // Ben did not start the Conversation, but his Turn counts it for him.
      expect(person("ben@example.com")).toMatchObject({
        actor: { fullName: "Ben Example" },
        lastSeenAt: "2026-06-14T11:00:00.000Z",
        windows: { 7: { conversations: 1, costUsd: 0.3, durationMs: 1_000 } },
      });
      // Ana ran two Turns on two days in her own Conversation. It failed.
      for (const [turnId, at, status] of [
        ["ana-own-1", "2026-06-13T10:00:00.000Z", "idle"],
        ["ana-own-2", "2026-06-14T10:30:00.000Z", "failed"],
      ] as const) {
        await store.recordExecution({
          actorIdentityId: await turnActorIdentityId(testApp(), fixture, ana),
          conversationId: "slack:C1:ana-own",
          createdAtMs: Date.parse(at),
          destination: { channelId: "C1", platform: "slack", teamId: "T1" },
          execution: { runId: turnId, status, updatedAtMs: Date.parse(at) },
          lastActivityAtMs: Date.parse(at),
          metrics: { durationMs: 0 },
          updatedAtMs: Date.parse(at),
        });
      }
      await recordTurnFailure(testApp(), "slack:C1:ana-own", "ana-own-2");
      const profile = await readPeopleProfileFromSql(
        testApp(),
        testApp().sql.db(),
        "ana@example.com",
      );
      // Recent order follows Ana's own last Turn, not Ben's later activity.
      expect(
        profile.recentConversations.map((item) => item.conversationId),
      ).toEqual(["slack:C1:ana-own", conversationId]);
      // The failure counts once, on the day of her last Turn in it.
      const day = (date: string) =>
        profile.activityDays.find((entry) => entry.date === date);
      expect(day("2026-06-13")).toMatchObject({ conversations: 1, failed: 0 });
      expect(day("2026-06-14")).toMatchObject({ conversations: 2, failed: 1 });
      expect(profile.totals).toMatchObject({ conversations: 2, failed: 1 });
      // A failed Turn fails the shared root for each person who ran a Turn
      // in it, on the day of their last Turn, until a later Turn starts.
      const failed = async (email: string) => {
        const { activityDays, locations, totals } =
          await readPeopleProfileFromSql(testApp(), testApp().sql.db(), email);
        return {
          day: activityDays.find((entry) => entry.date === "2026-06-14")
            ?.failed,
          locations: locations.map((location) => location.failed),
          totals: totals.failed,
        };
      };
      await recordTurnFailure(testApp(), conversationId, "shared-failed");
      await expect(failed("ana@example.com")).resolves.toEqual({
        day: 2,
        locations: [2],
        totals: 2,
      });
      await expect(failed("ben@example.com")).resolves.toEqual({
        day: 1,
        locations: [1],
        totals: 1,
      });
      await recordTurnStart(testApp(), conversationId, "shared-retry");
      await expect(failed("ana@example.com")).resolves.toEqual({
        day: 1,
        locations: [1],
        totals: 1,
      });
      await expect(failed("ben@example.com")).resolves.toEqual({
        day: 0,
        locations: [0],
        totals: 0,
      });

      const nowMs = Date.now();
      expect(
        await readPersonalSpendFromSql(
          testApp().sql.db(),
          "ana@example.com",
          nowMs,
        ),
      ).toMatchObject({ thirtyDaysUsd: 0.1 });
      expect(
        await readPersonalSpendFromSql(
          testApp().sql.db(),
          "ben@example.com",
          nowMs,
        ),
      ).toMatchObject({ thirtyDaysUsd: 0.3 });
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });
});
