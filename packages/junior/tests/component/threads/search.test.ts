import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { storeThreadEmbedding } from "@/threads/embedding";
import { searchThreads } from "@/threads/search";
import { resolveAnnotationFilter } from "@/threads/sql/annotation-filter";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { juniorThreads } from "@/db/schema";
import { readThreadMetadata } from "@/threads/metadata/store";
import { storeThreadMetadataFixture } from "../../fixtures/thread-metadata";
import { createJuniorSqlFixture, useDatabase } from "../../fixtures/sql";
import { useAppContext } from "../../fixtures/app-context";

useDatabase();

const testApp = useAppContext();

describe("Conversation search", () => {
  it("searches the summary of public roots of every surface", async () => {
    const fixture = await createJuniorSqlFixture();
    try {
      await migrateSchema(fixture.sql);
      const db = fixture.sql.db();
      const threads = createSqlStore(fixture.sql, testApp().state);
      const currentThreadId = "slack:CREQUEST:1700000000.100000";
      const targetThreadId = "slack:CARCHIVE:1700000000.200000";
      const otherTenantId = "slack:COTHER:1700000000.300000";
      const privateId = "slack:CPRIVATE:1700000000.400000";
      const childId = "slack:CARCHIVE:1700000000.500000";
      const publicLocalId = "local:test:public-brief-search";

      const recordSlack = async (args: {
        channelId: string;
        threadId: string;
        teamId?: string;
        visibility: "private" | "public";
      }) => {
        await threads.recordActivity({
          channelName: `${args.channelId.toLowerCase()}-name`,
          threadId: args.threadId,
          destination: {
            platform: "slack",
            teamId: args.teamId ?? "T123",
            channelId: args.channelId,
          },
          nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
          source: "slack",
          title: `Title for ${args.channelId}`,
          visibility: args.visibility,
        });
      };
      await recordSlack({
        channelId: "CREQUEST",
        threadId: currentThreadId,
        visibility: "public",
      });
      await recordSlack({
        channelId: "CARCHIVE",
        threadId: targetThreadId,
        visibility: "public",
      });
      await recordSlack({
        channelId: "COTHER",
        threadId: otherTenantId,
        teamId: "TOTHER",
        visibility: "public",
      });
      await recordSlack({
        channelId: "CPRIVATE",
        threadId: privateId,
        visibility: "private",
      });
      await threads.createChild({
        kind: "task",
        childThreadId: childId,
        parentThreadId: targetThreadId,
        nowMs: Date.parse("2026-07-01T12:01:00.000Z"),
        source: "slack",
      });
      await recordSlack({
        channelId: "CARCHIVE",
        threadId: childId,
        visibility: "public",
      });
      await threads.recordActivity({
        threadId: publicLocalId,
        destination: { platform: "local", threadId: publicLocalId },
        nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
        source: "local",
        title: "Public web summary",
        visibility: "public",
      });

      let throughSeq = 0;
      const append = async (args: { threadId: string; summary: string }) =>
        await storeThreadMetadataFixture(db, {
          threadId: args.threadId,
          summary: args.summary,
          throughSeq: (throughSeq += 1),
        });

      await append({
        threadId: currentThreadId,
        summary: "The current deployment decision stays excluded.",
      });
      await append({
        threadId: targetThreadId,
        summary: "The obsolete migration choice was replaced.",
      });
      await append({
        threadId: targetThreadId,
        summary: "The deployment decision uses the blue rollout.",
      });
      await append({
        threadId: otherTenantId,
        summary: "Another workspace has a deployment decision.",
      });
      await append({
        threadId: privateId,
        summary: "The private deployment decision stays private.",
      });
      await append({
        threadId: childId,
        summary: "The child deployment decision is a child agent.",
      });
      await append({
        threadId: publicLocalId,
        summary: "The browser launch decision is public.",
      });
      const updatedAt = new Date("2026-07-02T12:00:00.000Z");
      await db
        .update(juniorThreads)
        .set({
          lastActivityAt: updatedAt,
          transcriptPurgedAt: new Date("2026-07-03T12:00:00.000Z"),
        })
        .where(eq(juniorThreads.threadId, targetThreadId));
      await createPluginAnnotations({
        threadId: targetThreadId,
        db,
        plugin: "code-host",
      }).upsert({
        kind: "resource_link",
        key: "acme/widget#12",
        url: "https://example.com/acme/widget/12",
      });

      const deploymentMatches = await searchThreads(testApp(), db, {
        requesterThreadId: currentThreadId,
        search: {
          includeArchived: false,
          rootsOnly: true,
          limit: 10,
          query: "deployment decision",
        },
      });
      expect(deploymentMatches.map((match) => match.threadId).sort()).toEqual(
        [otherTenantId, targetThreadId].sort(),
      );

      const unsummarizedId = "slack:CTITLE:1700000000.600000";
      await threads.recordActivity({
        channelName: "ctitle-name",
        threadId: unsummarizedId,
        destination: { platform: "slack", teamId: "T123", channelId: "CTITLE" },
        nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
        source: "slack",
        title: "Deployment decision in progress",
        visibility: "public",
      });
      const titleSearch = {
        includeArchived: false,
        limit: 10,
        query: "deployment decision",
        rootsOnly: true,
      };
      expect(
        (
          await searchThreads(testApp(), db, {
            requesterThreadId: currentThreadId,
            search: titleSearch,
          })
        ).map((match) => match.threadId),
      ).toContain(unsummarizedId);

      const withChildren = await searchThreads(testApp(), db, {
        requesterThreadId: currentThreadId,
        search: {
          includeArchived: false,
          limit: 10,
          query: "child deployment decision",
          rootsOnly: false,
        },
      });
      expect(withChildren).toContainEqual(
        expect.objectContaining({
          kind: "task",
          threadId: childId,
          rootThreadId: targetThreadId,
        }),
      );

      await db
        .update(juniorThreads)
        .set({ archivedAt: new Date("2026-07-04T12:00:00.000Z") })
        .where(eq(juniorThreads.threadId, targetThreadId));
      const childSearch = {
        limit: 10,
        query: "child deployment decision",
        rootsOnly: false,
      };
      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: currentThreadId,
          search: { ...childSearch, includeArchived: false },
        }),
      ).resolves.not.toContainEqual(
        expect.objectContaining({ threadId: childId }),
      );
      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: currentThreadId,
          search: { ...childSearch, includeArchived: true },
        }),
      ).resolves.toContainEqual(
        expect.objectContaining({ archived: true, threadId: childId }),
      );
      await db
        .update(juniorThreads)
        .set({ archivedAt: null })
        .where(eq(juniorThreads.threadId, targetThreadId));

      const matches = await searchThreads(testApp(), db, {
        requesterThreadId: currentThreadId,
        search: {
          includeArchived: false,
          rootsOnly: true,
          limit: 10,
          query: "blue rollout",
        },
      });
      expect(matches).toEqual([
        expect.objectContaining({
          channelName: "carchive-name",
          threadId: targetThreadId,
          links: [
            { label: "example.com", url: "https://example.com/acme/widget/12" },
          ],
          providerDestinationId: "CARCHIVE",
          summary: "The deployment decision uses the blue rollout.",
          title: "Title for CARCHIVE",
          transcriptPurged: true,
          updatedAtMs: updatedAt.getTime(),
        }),
      ]);
      expect(matches[0]?.excerpt).toContain("**blue**");

      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: currentThreadId,
          search: {
            includeArchived: false,
            rootsOnly: true,
            limit: 10,
            query: "obsolete migration",
          },
        }),
      ).resolves.toEqual([]);

      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: currentThreadId,
          search: {
            includeArchived: false,
            rootsOnly: true,
            limit: 10,
            afterMs: Date.parse("2026-07-02T00:00:00.000Z"),
            annotation: await resolveAnnotationFilter(
              db,
              "ACME/WIDGET",
              testApp().plugins,
            ),
            beforeMs: Date.parse("2026-07-03T00:00:00.000Z"),
            channelId: "CARCHIVE",
          },
        }),
      ).resolves.toEqual([
        expect.objectContaining({ threadId: targetThreadId }),
      ]);

      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: currentThreadId,
          search: {
            includeArchived: false,
            rootsOnly: true,
            limit: 10,
            query: "browser launch",
          },
        }),
      ).resolves.toEqual([
        expect.objectContaining({ threadId: publicLocalId }),
      ]);
    } finally {
      await fixture.close();
    }
  }, 15_000);

  it("finds summaries by meaning above the similarity floor, with the same access rules", async () => {
    const fixture = await createJuniorSqlFixture();
    try {
      await migrateSchema(fixture.sql);
      const db = fixture.sql.db();
      const threads = createSqlStore(fixture.sql, testApp().state);
      const requesterId = "slack:CREQUEST:1700000000.100000";
      const paraphraseId = "slack:CROLLOUT:1700000000.200000";
      const unrelatedId = "slack:CBILLING:1700000000.300000";
      const privateId = "slack:CPRIVATE:1700000000.400000";
      const staleId = "slack:CSTALE:1700000000.500000";
      const rollout = "Roll the release out to production in stages";
      const query = "ship a new build to prod gradually";
      const vectors: Record<string, number[]> = {
        [rollout]: [1, 0, 0],
        [query]: [0.9, 0.2, 0],
        "Quarterly invoice totals": [0, 1, 0],
        "Stale rollout notes": [1, 0, 0],
        "Notes about lunch": [0, 0, 1],
      };
      const embedder: PluginEmbedder = {
        model: "test-embedding",
        provider: "test",
        async embedTexts({ texts }) {
          return {
            dimensions: 3,
            model: "test-embedding",
            provider: "test",
            vectors: texts.map((text) => {
              const vector = vectors[text.split("\n").at(-1)!];
              if (!vector) throw new Error(`No test vector for ${text}`);
              return vector;
            }),
          };
        },
      };
      const seed = async (args: {
        channelId: string;
        threadId: string;
        summaries: string[];
        visibility: "private" | "public";
      }) => {
        await threads.recordActivity({
          threadId: args.threadId,
          destination: {
            platform: "slack",
            teamId: "T123",
            channelId: args.channelId,
          },
          nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
          source: "slack",
          title: `Title for ${args.channelId}`,
          visibility: args.visibility,
        });
        for (const [index, summary] of args.summaries.entries()) {
          await storeThreadMetadataFixture(db, {
            threadId: args.threadId,
            summary,
            throughSeq: index + 1,
          });
          if (index === 0) {
            await storeThreadEmbedding(db, embedder, {
              threadId: args.threadId,
              metadata: (await readThreadMetadata(db, args.threadId))!,
            });
          }
        }
      };
      await seed({
        channelId: "CREQUEST",
        threadId: requesterId,
        summaries: [rollout],
        visibility: "public",
      });
      await seed({
        channelId: "CROLLOUT",
        threadId: paraphraseId,
        summaries: [rollout],
        visibility: "public",
      });
      await seed({
        channelId: "CBILLING",
        threadId: unrelatedId,
        summaries: ["Quarterly invoice totals"],
        visibility: "public",
      });
      await seed({
        channelId: "CPRIVATE",
        threadId: privateId,
        summaries: [rollout],
        visibility: "private",
      });
      await seed({
        channelId: "CSTALE",
        threadId: staleId,
        summaries: ["Stale rollout notes", "Notes about lunch"],
        visibility: "public",
      });
      const search = {
        includeArchived: false,
        limit: 10,
        query,
        rootsOnly: true,
      };

      await expect(
        searchThreads(testApp(), db, {
          embedder,
          requesterThreadId: requesterId,
          search,
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          threadId: paraphraseId,
          summary: rollout,
        }),
      ]);
      await expect(
        searchThreads(testApp(), db, {
          requesterThreadId: requesterId,
          search,
        }),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 15_000);
});
