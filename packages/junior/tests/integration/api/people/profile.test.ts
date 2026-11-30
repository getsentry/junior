import { getAppContext } from "@/app/context";
import { describe, expect, test, vi } from "vitest";
import { signedInViewer } from "../../../fixtures/user";
import { eq } from "drizzle-orm";
import { createJuniorApi } from "@/api";
import { readPeopleListFromSql } from "@/api/people/list.query";
import { readPeopleProfileFromSql } from "@/api/people/profile.query";
import { readConversationDetail } from "@/api/conversations/detail";
import { actorProfileReportSchema, apiErrorSchema } from "@/api/schema";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import {
  createConversationId,
  recordWebConversationActivity,
} from "@/chat/conversations/web-input";
import {
  juniorConversationMetrics,
  juniorConversations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import {
  buildJuniorSqlConversation,
  createConfiguredJuniorSqlFixture,
} from "../../../fixtures/sql";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import {
  recordTurn,
  seedDisplayNameBackfill,
  seedPeople,
  turnActorIdentityId,
} from "./fixture";

describe("people profile API", () => {
  test("validates and decodes profile identifiers", async () => {
    const fixture = createConfiguredJuniorSqlFixture(getAppContext());
    try {
      await migrateSchema(fixture.sql);
      const app = createJuniorApi({ app: getAppContext() });

      const invalid = await app.request("http://localhost/api/people/%20");
      expect(invalid.status).toBe(400);
      expect(apiErrorSchema.parse(await invalid.json())).toEqual({
        error: "Invalid route parameters.",
      });

      const encoded = await app.request(
        "http://localhost/api/people/person%25tag%40example.com",
      );
      expect(encoded.status).toBe(200);
      expect(
        actorProfileReportSchema.parse(await encoded.json()),
      ).toMatchObject({
        actor: { email: "person%tag@example.com" },
      });
    } finally {
      await fixture.close();
    }
  });

  test("derives child participation and visibility from its root", async () => {
    const fixture = createConfiguredJuniorSqlFixture(getAppContext());
    const store = createSqlStore(fixture.sql, getAppContext().state);
    const rootConversationId = "slack:G-private:root";
    const childConversationId = "slack:C-public:child";
    const ownerChildConversationId = "slack:C-public:owner-child";

    try {
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        conversationId: rootConversationId,
        actor: {
          email: "owner@example.com",
          platform: "slack",
          slackUserId: "U-owner",
          teamId: "T1",
        },
        destination: {
          channelId: "GPRIVATE",
          platform: "slack",
          teamId: "T1",
        },
        title: "Private root title",
        visibility: "private",
      });
      await store.recordActivity({
        conversationId: childConversationId,
        actor: {
          email: "child@example.com",
          platform: "slack",
          slackUserId: "U-child",
          teamId: "T1",
        },
        destination: {
          channelId: "CPUBLIC",
          platform: "slack",
          teamId: "T1",
        },
        title: "Child participant title",
        visibility: "public",
      });
      await store.recordActivity({
        conversationId: ownerChildConversationId,
        actor: {
          email: "owner@example.com",
          platform: "slack",
          slackUserId: "U-owner",
          teamId: "T1",
        },
        destination: {
          channelId: "CPUBLIC",
          platform: "slack",
          teamId: "T1",
        },
        title: "Owner child title",
        visibility: "public",
      });
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({
          kind: "task",
          parentConversationId: rootConversationId,
          rootConversationId,
          visibility: null,
        })
        .where(eq(juniorConversations.conversationId, childConversationId));
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({
          kind: "task",
          parentConversationId: rootConversationId,
          rootConversationId,
          visibility: null,
        })
        .where(
          eq(juniorConversations.conversationId, ownerChildConversationId),
        );
      // Each Turn records its own Actor. The child participant's Turn is
      // theirs, not the root owner's.
      const owner = { email: "owner@example.com", slackUserId: "U-owner" };
      const child = { email: "child@example.com", slackUserId: "U-child" };
      for (const [conversationId, actor, durationMs, totalTokens] of [
        [rootConversationId, owner, 300, 3],
        [childConversationId, child, 700, 7],
        [ownerChildConversationId, owner, 500, 5],
      ] as const) {
        const nowMs = Date.now();
        await store.recordExecution({
          actorIdentityId: await turnActorIdentityId(fixture, actor),
          conversationId,
          createdAtMs: nowMs,
          execution: { runId: `${conversationId}:turn`, status: "idle" },
          lastActivityAtMs: nowMs,
          metrics: { durationMs, usage: { totalTokens } },
          updatedAtMs: nowMs,
        });
      }

      const rootReport = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "owner@example.com",
        {
          viewer: await signedInViewer(getAppContext(), "owner@example.com"),
        },
      );
      expect(rootReport.recentConversations).toHaveLength(2);
      expect(rootReport.recentConversations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            conversationId: rootConversationId,
            cumulativeDurationMs: 1_500,
            cumulativeUsage: { totalTokens: 15 },
          }),
          expect.objectContaining({
            conversationId: ownerChildConversationId,
            cumulativeDurationMs: 500,
            cumulativeUsage: { totalTokens: 5 },
          }),
        ]),
      );
      // Turns in a child count toward its root Conversation, once.
      expect(rootReport).toMatchObject({
        locations: expect.arrayContaining([
          expect.objectContaining({ durationMs: 800, tokens: 8 }),
        ]),
        surfaces: [
          expect.objectContaining({
            conversations: 1,
            durationMs: 800,
            tokens: 8,
          }),
        ],
        totals: {
          conversations: 1,
          durationMs: 800,
          tokens: 8,
        },
      });
      expect(rootReport.activityDays).toContainEqual(
        expect.objectContaining({
          conversations: 1,
          durationMs: 800,
          tokens: 8,
        }),
      );
      const directory = await readPeopleListFromSql(getAppContext().sql.db());
      expect(
        directory.people.find(
          (person) => person.actor.email === "owner@example.com",
        ),
      ).toMatchObject({
        windows: { 90: { conversations: 1, durationMs: 800 } },
      });

      const report = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "child@example.com",
        {
          viewer: await signedInViewer(getAppContext(), "OWNER@example.com"),
        },
      );

      expect(report.recentConversations).toEqual([
        expect.objectContaining({
          conversationId: childConversationId,
          displayTitle: "Child participant title",
          isParticipant: true,
        }),
      ]);
      expect(report.totals).toMatchObject({
        conversations: 1,
        durationMs: 700,
        tokens: 7,
      });
      expect(report.recentConversations[0]).not.toHaveProperty("locationId");
      const detail = await readConversationDetail(
        getAppContext(),
        childConversationId,
        {
          viewer: await signedInViewer(getAppContext(), "owner@example.com"),
        },
      );
      expect(detail).toMatchObject(report.recentConversations[0] ?? {});

      const malformedConversationId = "slack:C-public:malformed-root";
      await store.recordActivity({
        conversationId: malformedConversationId,
        actor: {
          email: "malformed@example.com",
          platform: "slack",
          slackUserId: "U-malformed",
          teamId: "T1",
        },
        destination: {
          channelId: "CPUBLIC",
          platform: "slack",
          teamId: "T1",
        },
        title: "Malformed title must stay private",
        visibility: "public",
      });
      await fixture.sql
        .db()
        .update(juniorConversations)
        .set({ rootConversationId })
        .where(eq(juniorConversations.conversationId, malformedConversationId));
      await recordTurn(fixture, {
        actor: { email: "malformed@example.com", slackUserId: "U-malformed" },
        atMs: Date.now(),
        conversationId: malformedConversationId,
        runId: "malformed-turn",
      });

      const malformed = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "malformed@example.com",
        { viewer: await signedInViewer(getAppContext(), "owner@example.com") },
      );
      expect(malformed.recentConversations).toEqual([
        expect.objectContaining({
          conversationId: malformedConversationId,
          displayTitle: "Private Conversation",
          isParticipant: false,
        }),
      ]);
    } finally {
      await fixture.close();
    }
  });

  test("reads profiles case-insensitively from shared verified identity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(getAppContext());

    try {
      await seedPeople(fixture);

      const report = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "ALICE@example.com",
      );

      expect(report).toMatchObject({
        actor: {
          email: "alice@example.com",
          fullName: "Alice Example",
        },
        totals: {
          active: 1,
          activeDays: 2,
          conversations: 2,
          durationMs: 1_500,
          failed: 1,
          tokens: 150,
        },
        locations: [
          expect.objectContaining({
            conversations: 1,
            durationMs: 1_000,
            label: "#proj-alpha",
            tokens: 100,
          }),
          expect.objectContaining({
            conversations: 1,
            durationMs: 500,
            failed: 1,
            label: "Private Conversation",
            tokens: 50,
          }),
        ],
      });
      expect(report.activityDays).toHaveLength(365);
      expect(
        report.activityDays.find((day) => day.date === "2026-06-12"),
      ).toMatchObject({
        conversations: 1,
        costUsd: 0.17,
        durationMs: 500,
        failed: 1,
        tokens: 50,
      });
      expect(
        report.recentConversations.map((item) => item.conversationId),
      ).toEqual(["slack:C4:456", "slack:C1:123"]);
      expect(report.recentConversations.map((item) => item.status)).toEqual([
        "failed",
        "working",
      ]);
      expect(report.recentConversations[0]).toMatchObject({
        channelName: "Private Conversation",
        channelNameRedacted: true,
        displayTitle: "Private Conversation",
      });
      expect(report.recentConversations[1]).toMatchObject({
        conversationId: "slack:C1:123",
        locationId: expect.any(String),
      });

      const untrusted = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "untrusted@example.com",
      );
      expect(untrusted).toMatchObject({
        actor: {
          email: "untrusted@example.com",
        },
        totals: {
          conversations: 0,
        },
      });

      const blank = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "  ",
      );
      expect(blank).toMatchObject({
        actor: {
          email: "",
        },
        totals: {
          conversations: 0,
        },
      });

      await seedDisplayNameBackfill(fixture);
      const backfilled = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "nameless@example.com",
      );
      expect(backfilled).toMatchObject({
        actor: {
          email: "nameless@example.com",
          fullName: "Named Later",
        },
        totals: {
          conversations: 2,
        },
      });
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  test("includes dashboard conversations without a Slack subject", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(getAppContext());
    const store = createSqlStore(fixture.sql, getAppContext().state);

    try {
      await migrateSchema(fixture.sql);
      const webActor = {
        email: "web@example.com",
        fullName: "Web Example",
        platform: "web",
        userId: "web@example.com",
      } as const;
      const webConversationId = createConversationId({
        actorEmail: "web@example.com",
        idempotencyKey: "web-profile",
      });
      await recordWebConversationActivity(getAppContext(), {
        actor: webActor,
        conversationId: webConversationId,
        conversationStore: store,
        nowMs: Date.parse("2026-06-15T11:00:00.000Z"),
      });

      await store.recordExecution({
        actorIdentityId: await resolveActorIdentityId(
          getAppContext(),
          fixture.sql,
          webActor,
        ),
        conversationId: webConversationId,
        createdAtMs: Date.parse("2026-06-15T11:00:00.000Z"),
        execution: { runId: "web-turn", status: "idle" },
        lastActivityAtMs: Date.parse("2026-06-15T11:00:00.000Z"),
        metrics: { durationMs: 0 },
        updatedAtMs: Date.parse("2026-06-15T11:00:00.000Z"),
      });

      const report = await readPeopleProfileFromSql(
        getAppContext(),
        getAppContext().sql.db(),
        "web@example.com",
      );
      expect(report.totals.conversations).toBe(1);
      expect(report.actor).toEqual({
        email: "web@example.com",
        fullName: "Web Example",
      });
      expect(report.surfaces.map((item) => item.label)).toEqual(["API"]);
      expect(report.recentConversations[0]?.actorIdentity).toEqual({
        email: "web@example.com",
        fullName: "Web Example",
      });
      const directory = await readPeopleListFromSql(getAppContext().sql.db());
      expect(directory.people.map((person) => person.actor)).toEqual([
        { email: "web@example.com", fullName: "Web Example" },
      ]);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  test("aggregates every actor conversation and bounds only recent rows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));
    const fixture = createConfiguredJuniorSqlFixture(getAppContext());
    const store = createSqlStore(fixture.sql, getAppContext().state);

    try {
      await migrateSchema(fixture.sql);
      const nowMs = Date.parse("2026-06-15T11:00:00.000Z");
      await store.recordActivity({
        conversationId: "slack:C1:seed",
        destination: {
          platform: "slack" as const,
          teamId: "T1",
          channelId: "C1",
        },
        actor: {
          email: "aggregate@example.com",
          fullName: "Aggregate Example",
          platform: "slack",
          slackUserId: "U-aggregate",
          teamId: "T1",
        },
        source: "slack",
        nowMs,
      });
      const [identity] = await fixture.sql
        .db()
        .select()
        .from(juniorIdentities)
        .where(eq(juniorIdentities.providerSubjectId, "U-aggregate"));
      expect(identity).toBeDefined();

      const now = new Date(nowMs);
      const conversations = Array.from({ length: 5_000 }, (_, index) =>
        buildJuniorSqlConversation({
          actorIdentityId: identity?.id,
          conversationId: `slack:C1:aggregate:${index}`,
          destination: null,
          destinationId: null,
          createdAt: now,
          lastActivityAt: now,
          updatedAt: now,
        }),
      );
      // Each Conversation has one Turn by the same Actor.
      const metrics = conversations.flatMap(({ conversationId }) =>
        (
          [
            ["duration_ms", 2],
            ["total_tokens", 3],
          ] as const
        ).map(([metric, value]) => ({
          actorIdentityId: identity?.id,
          conversationId,
          metric,
          occurredAt: now,
          runId: `${conversationId}:turn`,
          updatedAt: now,
          value,
        })),
      );
      for (let offset = 0; offset < conversations.length; offset += 500) {
        await fixture.sql
          .db()
          .insert(juniorConversations)
          .values(conversations.slice(offset, offset + 500));
      }
      for (let offset = 0; offset < metrics.length; offset += 1_000) {
        await fixture.sql
          .db()
          .insert(juniorConversationMetrics)
          .values(metrics.slice(offset, offset + 1_000));
      }

      // Other people, so a plan that groups by every user in the table costs
      // its active-days subquery once for each of them.
      await fixture.sql
        .db()
        .insert(juniorUsers)
        .values(
          Array.from({ length: 300 }, (_, index) => ({
            id: `other-${index}`,
            primaryEmail: `other-${index}@example.com`,
            primaryEmailNormalized: `other-${index}@example.com`,
            createdAt: now,
            updatedAt: now,
          })),
        );
      await fixture.sql.query("analyze");

      // The seed Conversation has no Turn, so it does not count.
      // Aggregates in one round, then the recent rows' access and usage.
      const report = await expectSqlBudget(
        () =>
          readPeopleProfileFromSql(
            getAppContext(),
            getAppContext().sql.db(),
            "aggregate@example.com",
          ),
        { statements: 10, serialRounds: 2 },
      );
      expect(report.totals).toMatchObject({
        conversations: 5_000,
        durationMs: 10_000,
        tokens: 15_000,
      });
      expect(report.recentConversations).toHaveLength(25);
      expect(
        report.activityDays.find((day) => day.date === "2026-06-15"),
      ).toMatchObject({
        conversations: 5_000,
        durationMs: 10_000,
        tokens: 15_000,
      });
      const directory = await readPeopleListFromSql(getAppContext().sql.db());
      expect(directory.people).toEqual([
        expect.objectContaining({
          actor: expect.objectContaining({
            email: "aggregate@example.com",
          }),
          windows: expect.objectContaining({
            90: expect.objectContaining({
              conversations: 5_000,
              durationMs: 10_000,
            }),
          }),
        }),
      ]);
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });
});
