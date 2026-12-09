import { asc, eq } from "drizzle-orm";
import { defineJuniorPlugins } from "@/app";
import { githubPlugin } from "@sentry/junior-github";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { recordAutomationExecution } from "@/automations/execution-stats";
import { recordCodeChange } from "@/chat/code/store";
import { runConversationEmbeddingBackfill } from "@/conversations/embedding-backfill";
import { createPluginConversations } from "@/conversations/plugin-search";
import {
  createPluginEmbedder,
  createPluginReranker,
} from "@/chat/plugins/model";
import { createPluginAnnotations } from "@/chat/plugins/annotations";
import { parseSlackTeamId } from "@/chat/slack/ids";
import { createSlackConversationSearchChannelPort } from "@/chat/slack/tool-support/conversation-search";
import { createListAgentsTool } from "@/chat/tools/runtime/list-agents";
import { juniorConversationEmbeddings, juniorConversations } from "@/db/schema";
import { slackSpawnInput } from "../fixtures/child-agents";
import { startChildAgent } from "../fixtures/child-agent-start";
import { storeConversationMetadataFixture } from "../fixtures/conversation-metadata";
import { seedMcpAutomation, seedMcpConversation } from "../fixtures/mcp-tools";
import { createHarness } from "../fixtures/thread-input";
import { signedInViewer } from "../fixtures/user";
import { patchConfig } from "../fixtures/config";
import {
  chatGetPermalinkOk,
  slackError,
} from "../fixtures/slack/factories/api";
import { queueSlackApiResponse } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { mockRetrievalModels } from "../fixtures/retrieval-models";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();

function pluginRetrievalModels() {
  return {
    embedder: createPluginEmbedder(testApp().config, "github"),
    requesterUserId: async () => undefined,
    reranker: createPluginReranker(testApp().config, "github"),
  };
}

const teamId = parseSlackTeamId("T123");
if (!teamId) {
  throw new Error("test Slack team id did not parse");
}

async function executeTool<TInput>(tool: any, input: TInput) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return await tool.execute(input, {} as any);
}

describe("listAgents query", () => {
  it("finds Conversations that it may read, its team first, then its person's, and says how much of a summary it cut", async () => {
    const recordPublic = async (channelId: string, title: string) => {
      const conversationId = `slack:${channelId}:1700000000.100000`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: { platform: "slack", teamId: "T123", channelId },
        nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
        source: "slack",
        title,
        visibility: "public",
      });
      return conversationId;
    };
    const other = await recordPublic("CARCHIVE", "Launch decision");
    const summary = `The launch decision uses a blue rollout. ${"More detail. ".repeat(100)}`;
    await storeConversationMetadataFixture(testApp().sql.db(), {
      conversationId: other,
      summary,
      throughSeq: 1,
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:CPRIVATE:1700000000.100000",
      destination: { platform: "slack", teamId: "T123", channelId: "CPRIVATE" },
      nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
      source: "slack",
      title: "Launch decision in private",
      visibility: "private",
    });
    const requester = await recordPublic("CREQUEST", "Planning");
    // An older child agent of the requester still ranks first.
    const harness = await createHarness(testApp());
    let child: string;
    try {
      child = await startChildAgent(testApp(), {
        actor: slackSpawnInput.actor,
        conversationStore: harness.conversationStore,
        idempotencyKey: "launch-child",
        kind: "thread",
        nowMs: Date.parse("2026-06-01T12:00:00.000Z"),
        parentConversationId: requester,
        queue: harness.queue,
        state: harness.state,
        title: "Launch decision follow-up",
      });
    } finally {
      await harness.close();
    }
    // Its person takes part in this one. It matches the query less closely
    // than the other public match and still ranks before it.
    const person = await signedInViewer(
      testApp(),
      "list-agents-person@example.com",
    );
    const personWork = "slack:CPERSON:1700000000.100000";
    await seedMcpConversation(testApp(), {
      conversationId: personWork,
      email: "list-agents-person@example.com",
      title: "Launch window and the decision log",
    });
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });

    const tool = createListAgentsTool(configured, {
      conversationId: requester,
      resolvePersonUserId: async () => person.id,
    });
    // Default values and a limit alone still list the team.
    expect(
      await executeTool(tool, {
        include_archived: false,
        limit: 10,
        participating: false,
        roots_only: true,
      }),
    ).toEqual(await executeTool(tool, {}));
    const result = await executeTool(tool, { query: "launch decision" });

    expect(result.agents).toEqual([
      expect.objectContaining({
        relation: "child",
        conversation_id: child,
        kind: "thread",
      }),
      expect.objectContaining({
        relation: "other",
        conversation_id: personWork,
      }),
      {
        relation: "other",
        conversation_id: other,
        excerpt: expect.stringContaining("**launch**"),
        kind: "thread",
        status: "idle",
        summary: expect.stringMatching(
          /… \[\d+ more characters cut\. Read the conversation with searchConversationEvents\.\]$/,
        ),
        title: "Launch decision",
        updated_at: expect.any(String),
        url: `https://junior.example.com/conversations/${encodeURIComponent(other)}`,
        // Its updates do not reach the requester, so it offers a Watch.
        subscribable: {
          identifier: other,
          label: "Conversation Launch decision",
          namespace: "junior",
          supported_events: ["agent.update"],
          suggested_events: ["agent.update"],
          type: "agent",
        },
      },
    ]);
    expect(result.agents[0]).not.toHaveProperty("subscribable");
    const cut = /\[(\d+) more characters cut/.exec(
      result.agents[2].summary,
    )?.[1];
    expect(result.agents[2].summary.startsWith(summary.slice(0, 1_000))).toBe(
      true,
    );
    expect(Number(cut)).toBe(summary.length - 1_000);
  });

  it("returns bounded summary details with a dashboard link, else a best-effort Slack link", async () => {
    // GitHub makes the label of the link. Search reads no state.
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const conversationId = "slack:CARCHIVE:1700000000.100000";
    await appContext.stores.conversations.recordActivity({
      conversationId,
      channelName: "archive",
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: "CARCHIVE",
      },
      nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
      source: "slack",
      title: "Launch decision",
      visibility: "public",
    });
    await storeConversationMetadataFixture(appContext.sql.db(), {
      conversationId,
      summary: "The launch decision uses a blue rollout.",
      throughSeq: 1,
    });
    await createPluginAnnotations({
      conversationId,
      db: appContext.sql.db(),
      plugin: "github",
    }).upsert({
      kind: "resource_link",
      key: "getsentry/junior#1805",
      url: "https://github.com/getsentry/junior/pull/1805",
    });
    const configured = patchConfig(appContext, {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });

    const tool = createListAgentsTool(configured, {
      channels: createSlackConversationSearchChannelPort(configured, teamId),
      conversationId: "slack:CREQUEST:1700000000.900000",
    });
    expect(tool.inputSchema["properties"]).toHaveProperty("channel_id");
    const result = await executeTool(tool, {
      after: null,
      annotation: null,
      before: null,
      channel_id: null,
      limit: null,
      query: "launch decision",
    });

    expect(result).toEqual({
      agents: [
        {
          relation: "other",
          channel_id: "CARCHIVE",
          channel_name: "archive",
          conversation_id: conversationId,
          excerpt: expect.stringContaining("**launch**"),
          kind: "thread",
          links: [
            {
              label: "getsentry/junior#1805",
              url: "https://github.com/getsentry/junior/pull/1805",
            },
          ],
          status: "idle",
          summary: "The launch decision uses a blue rollout.",
          subscribable: expect.objectContaining({ identifier: conversationId }),
          title: "Launch decision",
          updated_at: expect.any(String),
          url: `https://junior.example.com/conversations/${encodeURIComponent(conversationId)}`,
        },
      ],
    });

    // Without the dashboard, the Slack thread is the link.
    const withoutDashboard = patchConfig(configured, {
      dashboard: undefined,
    });
    queueSlackApiResponse("chat.getPermalink", {
      body: chatGetPermalinkOk({
        permalink:
          "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
      }),
    });
    const toolWithoutDashboard = createListAgentsTool(withoutDashboard, {
      channels: createSlackConversationSearchChannelPort(
        withoutDashboard,
        teamId,
      ),
      conversationId: "slack:CREQUEST:1700000000.900000",
    });
    const resultWithThreadUrl = await executeTool(toolWithoutDashboard, {
      query: "launch decision",
    });
    expect(resultWithThreadUrl.agents[0]).toMatchObject({
      url: "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
    });

    queueSlackApiResponse("chat.getPermalink", {
      body: slackError({ error: "missing_scope" }),
    });
    const resultWithoutUrl = await executeTool(toolWithoutDashboard, {
      query: "launch decision",
    });
    expect(resultWithoutUrl.agents[0]).not.toHaveProperty("url");

    // A child agent gives the Slack channel and thread of its root.
    const childId = "agent:launch-child";
    await withoutDashboard.stores.conversations.createChild({
      childConversationId: childId,
      kind: "thread",
      parentConversationId: conversationId,
      nowMs: Date.parse("2026-07-01T12:01:00.000Z"),
      source: "slack",
      title: "Launch decision follow-up",
    });
    queueSlackApiResponse("chat.getPermalink", {
      body: chatGetPermalinkOk({
        permalink:
          "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
      }),
    });
    const childResult = await executeTool(toolWithoutDashboard, {
      query: "follow-up",
      roots_only: false,
    });
    expect(childResult.agents).toEqual([
      expect.objectContaining({
        channel_id: "CARCHIVE",
        channel_name: "archive",
        conversation_id: childId,
        kind: "thread",
        url: "https://example.slack.com/archives/CARCHIVE/p1700000000100000",
        root_conversation_id: conversationId,
      }),
    ]);

    const patched = patchConfig(withoutDashboard, {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    const publicTool = createListAgentsTool(patched, {
      conversationId: "local:test:current",
    });
    expect(publicTool.inputSchema["properties"]).not.toHaveProperty(
      "channel_id",
    );
    expect(() =>
      publicTool.prepareArguments({ channel_id: "CARCHIVE" }),
    ).toThrow("Invalid tool arguments");
    const publicResult = await executeTool(publicTool, {
      query: "launch decision",
    });
    expect(publicResult.agents[0]).toMatchObject({
      conversation_id: conversationId,
      url: `https://junior.example.com/conversations/${encodeURIComponent(conversationId)}`,
    });
    expect(publicResult.agents[0]).not.toHaveProperty("channel_id");
    expect(publicResult.agents[0]).not.toHaveProperty("channel_name");
  });

  it("embeds summaries again after a model change, so search finds them by meaning", async () => {
    const db = testApp().sql.db();
    const record = async (channelId: string, summary: string) => {
      const conversationId = `slack:${channelId}:1700000000.100000`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: { platform: "slack", teamId: "T123", channelId },
        nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
        source: "slack",
        title: `Title for ${channelId}`,
        visibility: "public",
      });
      await storeConversationMetadataFixture(db, {
        conversationId,
        summary,
        throughSeq: 1,
      });
      // The vector of the model before the change.
      await db.insert(juniorConversationEmbeddings).values({
        conversationId,
        dimensions: 3,
        embedding: [1, 0, 0],
        model: "retired-embedding-model",
        provider: "vercel-ai-gateway",
        throughSeq: 1,
      });
      return conversationId;
    };
    const kafka = await record("CKAFKA", "Kafka consumer lag spiked");
    const lunch = await record("CLUNCH", "Team lunch moved to Friday");

    // The fake model puts text about message queues on one axis.
    const requests: string[][] = [];
    const embedder: PluginEmbedder = {
      model: "current-embedding-model",
      provider: "vercel-ai-gateway",
      async embedTexts({ texts }) {
        requests.push(texts);
        return {
          dimensions: 2,
          model: "current-embedding-model",
          provider: "vercel-ai-gateway",
          vectors: texts.map((text) =>
            /kafka|queue/i.test(text) ? [1, 0] : [0, 1],
          ),
        };
      },
    };

    await runConversationEmbeddingBackfill(testApp(), embedder);
    await runConversationEmbeddingBackfill(testApp(), embedder);

    // One batch for both summaries. The second run finds the model done.
    expect(requests).toEqual([
      [
        "Title for CKAFKA\nKafka consumer lag spiked",
        "Title for CLUNCH\nTeam lunch moved to Friday",
      ],
    ]);
    await expect(
      db
        .select({
          conversationId: juniorConversationEmbeddings.conversationId,
          dimensions: juniorConversationEmbeddings.dimensions,
          model: juniorConversationEmbeddings.model,
        })
        .from(juniorConversationEmbeddings)
        .orderBy(asc(juniorConversationEmbeddings.conversationId)),
    ).resolves.toEqual([
      {
        conversationId: kafka,
        dimensions: 2,
        model: "current-embedding-model",
      },
      {
        conversationId: lunch,
        dimensions: 2,
        model: "current-embedding-model",
      },
    ]);

    const tool = createListAgentsTool(testApp(), {
      conversationId: "local:test:embedding-requester",
      embedder,
    });
    // No summary has these words. Only the new vectors match.
    const result = await executeTool(tool, { query: "message queue backlog" });
    expect(result.agents).toEqual([
      expect.objectContaining({ conversation_id: kafka }),
    ]);
  });

  it("lists the other runs of its Automation as its siblings in any channel it may read", async () => {
    const nowMs = Date.now();
    const recordRun = async (args: {
      automationId: string;
      channelId: string;
      minutesAgo: number;
      visibility?: "private" | "public";
    }) => {
      const conversationId = `slack:${args.channelId}:${args.automationId}-${args.minutesAgo}`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: args.channelId,
        },
        nowMs: nowMs - args.minutesAgo * 60_000,
        source: "slack",
        title: `Digest in ${args.channelId}`,
        visibility: args.visibility ?? "public",
      });
      await recordAutomationExecution(testApp(), args.automationId, {
        conversationId,
        executionId: `${args.automationId}:${args.minutesAgo}`,
        nowMs: nowMs - args.minutesAgo * 60_000,
      });
      return conversationId;
    };
    for (const id of ["sched_digest", "sched_other"]) {
      await seedMcpAutomation(testApp(), {
        email: "list-agents-runs@example.com",
        id,
        instruction: "Post the digest.",
        slackUserId: "U123",
        title: id,
        visibility: "public",
      });
    }
    // The Automation moved from COLD to CNEW.
    const oldRun = await recordRun({
      automationId: "sched_digest",
      channelId: "COLD",
      minutesAgo: 60,
    });
    const newRun = await recordRun({
      automationId: "sched_digest",
      channelId: "CNEW",
      minutesAgo: 30,
    });
    await recordRun({
      automationId: "sched_digest",
      channelId: "CPRIVATE",
      minutesAgo: 20,
      visibility: "private",
    });
    const otherRun = await recordRun({
      automationId: "sched_other",
      channelId: "CNEW",
      minutesAgo: 10,
    });
    const currentRun = await recordRun({
      automationId: "sched_digest",
      channelId: "CNEW",
      minutesAgo: 0,
    });
    const tool = createListAgentsTool(testApp(), {
      conversationId: currentRun,
    });
    const ids = (result: { agents: Array<{ conversation_id: string }> }) =>
      result.agents.map((agent) => agent.conversation_id);

    const team = await executeTool(tool, {});

    expect(team.agents).toEqual([
      expect.objectContaining({
        conversation_id: newRun,
        kind: "thread",
        relation: "sibling",
        subscribable: expect.objectContaining({ identifier: newRun }),
      }),
      expect.objectContaining({ conversation_id: oldRun, relation: "sibling" }),
    ]);
    // A search ranks the runs of its Automation first, as its team.
    const found = await executeTool(tool, { query: "digest" });
    expect(ids(found)).toEqual([newRun, oldRun, otherRun]);
    expect(found.agents[2].relation).toBe("other");
  });

  it("finds a linked resource by its reference or link, also after its repository is renamed", async () => {
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const db = appContext.sql.db();
    const conversationId = "slack:CRENAME:1700000000.100000";
    await appContext.stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "slack", teamId: "T123", channelId: "CRENAME" },
      nowMs: Date.parse("2026-07-01T12:00:00.000Z"),
      source: "slack",
      title: "Retry uploads",
      visibility: "public",
    });
    // GitHub renamed the repository after the Conversation opened the
    // pull request, so its Annotation keeps the old key and link.
    await createPluginAnnotations({
      conversationId,
      db,
      plugin: "github",
    }).upsert({
      kind: "object",
      key: "getsentry/uploads#12",
      objectType: "code_change",
      subject: { id: "1200", kind: "pull_request" },
      title: "Retry uploads",
      url: "https://github.com/getsentry/uploads/pull/12",
    });
    await recordCodeChange(db, "github", {
      number: 12,
      openedAt: new Date("2026-07-01T12:00:00.000Z"),
      providerId: "1200",
      repository: { name: "getsentry/uploader", providerId: "repo-uploads" },
      state: "open",
      updatedAt: new Date("2026-07-02T12:00:00.000Z"),
    });
    const tool = createListAgentsTool(appContext, {
      conversationId: "local:test:rename-requester",
    });
    const found = async (annotation: string) =>
      (await executeTool(tool, { annotation })).agents.map(
        (match: { conversation_id: string }) => match.conversation_id,
      );

    await expect(found("getsentry/uploader#12")).resolves.toEqual([
      conversationId,
    ]);
    await expect(
      found("https://github.com/getsentry/uploader/pull/12"),
    ).resolves.toEqual([conversationId]);
    // The stored key, its repository, and the stored link still match.
    await expect(found("GetSentry/Uploads#12")).resolves.toEqual([
      conversationId,
    ]);
    await expect(found("getsentry/uploads")).resolves.toEqual([conversationId]);
    await expect(
      found("https://github.com/getsentry/uploads/pull/12"),
    ).resolves.toEqual([conversationId]);
    await expect(found("getsentry/uploader#13")).resolves.toEqual([]);
    await expect(found("getsentry/upload")).resolves.toEqual([]);
  });

  it("lets plugin tools find other Conversations by the subject of an Annotation", async () => {
    // The Annotations name the repository by its name before a rename. The
    // subject is GitHub's id of the pull request, which the rename keeps.
    const key = "getsentry/junior-old#691";
    const subject = { id: "2900691", kind: "pull_request" };
    const db = testApp().sql.db();
    const nowMs = Date.now();
    const hourAgoMs = nowMs - 60 * 60 * 1000;
    const minuteAgoMs = nowMs - 60 * 1000;
    const monthAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000;
    const twoMonthsAgoMs = nowMs - 60 * 24 * 60 * 60 * 1000;
    const annotate = async (conversationId: string) =>
      await createPluginAnnotations({
        conversationId,
        db,
        plugin: "github",
      }).upsert({
        kind: "object",
        key,
        objectType: "code_change",
        subject,
        title: "Add events",
        url: "https://github.com/getsentry/junior-old/pull/691",
      });
    const record = async (args: {
      activityAtMs: number;
      annotated?: boolean;
      archived?: boolean;
      channelId: string;
      status?: "failed" | "working";
      summary?: string;
      visibility: "private" | "public";
    }) => {
      const conversationId = `slack:${args.channelId}:1700000000.100000`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: args.channelId,
        },
        nowMs: args.activityAtMs,
        source: "slack",
        title: `Work in ${args.channelId}`,
        visibility: args.visibility,
      });
      if (args.annotated !== false) await annotate(conversationId);
      await db
        .update(juniorConversations)
        .set({
          archivedAt: args.archived ? new Date(args.activityAtMs) : null,
          status: args.status ?? "idle",
        })
        .where(eq(juniorConversations.conversationId, conversationId));
      if (args.summary) {
        await storeConversationMetadataFixture(db, {
          conversationId,
          summary: args.summary,
          throughSeq: 1,
        });
      }
      return conversationId;
    };
    const requester = await record({
      activityAtMs: nowMs,
      channelId: "CREQUEST",
      visibility: "public",
    });
    // The requester's own child agent touched the pull request too.
    const ownChild = "agent:own-child";
    await testApp().stores.conversations.createChild({
      childConversationId: ownChild,
      kind: "task",
      parentConversationId: requester,
      nowMs,
      source: "slack",
    });
    await annotate(ownChild);
    // Its last activity is older than every idle match, and it still ranks
    // first.
    const working = await record({
      activityAtMs: twoMonthsAgoMs,
      channelId: "CWORKING",
      status: "working",
      summary: "Fixing the flaky test on the pull request.",
      visibility: "public",
    });
    const newer = await record({
      activityAtMs: minuteAgoMs,
      channelId: "CNEWER",
      visibility: "public",
    });
    // A parent that works on other things is not listed for its child's
    // Annotation. The child is.
    const parent = await record({
      activityAtMs: nowMs,
      annotated: false,
      channelId: "CPARENT",
      status: "working",
      visibility: "public",
    });
    const otherChild = "agent:other-child";
    await testApp().stores.conversations.createChild({
      childConversationId: otherChild,
      kind: "task",
      parentConversationId: parent,
      nowMs: hourAgoMs,
      source: "slack",
      title: "Review the pull request",
    });
    await annotate(otherChild);
    // Older than a week and not archived: still a match.
    const old = await record({
      activityAtMs: monthAgoMs,
      channelId: "COLD",
      status: "failed",
      visibility: "public",
    });
    await record({
      activityAtMs: nowMs,
      channelId: "CPRIVATE",
      visibility: "private",
    });
    await record({
      activityAtMs: nowMs,
      archived: true,
      channelId: "CARCHIVED",
      visibility: "public",
    });

    const conversations = createPluginConversations(
      testApp(),
      ownChild,
      "github",
      pluginRetrievalModels(),
    );

    const workingMatch = {
      conversationId: working,
      status: "working",
      summary: "Fixing the flaky test on the pull request.",
      title: "Work in CWORKING",
      updatedAt: new Date(twoMonthsAgoMs).toISOString(),
    };
    await expect(conversations.search({ subject })).resolves.toEqual([
      workingMatch,
      {
        conversationId: newer,
        status: "idle",
        title: "Work in CNEWER",
        updatedAt: new Date(minuteAgoMs).toISOString(),
      },
      {
        conversationId: otherChild,
        rootConversationId: parent,
        status: "idle",
        title: "Review the pull request",
        updatedAt: new Date(hourAgoMs).toISOString(),
      },
      {
        conversationId: old,
        status: "failed",
        title: "Work in COLD",
        updatedAt: new Date(monthAgoMs).toISOString(),
      },
    ]);
    // Newer idle matches do not push a working one past the limit.
    await expect(conversations.search({ limit: 1, subject })).resolves.toEqual([
      workingMatch,
    ]);
  });

  it("lets plugin tools find a card saved without its subject by its link", async () => {
    // A card from a pasted link can lack GitHub's id, so it has only its link.
    const db = testApp().sql.db();
    const url = "https://github.com/getsentry/junior/pull/691";
    const subject = { id: "2900691", kind: "pull_request" };
    const record = async (channelId: string) => {
      const conversationId = `slack:${channelId}:1700000000.100000`;
      await testApp().stores.conversations.recordActivity({
        conversationId,
        destination: { platform: "slack", teamId: "T123", channelId },
        nowMs: Date.now(),
        source: "slack",
        title: `Work in ${channelId}`,
        visibility: "public",
      });
      return conversationId;
    };
    const requester = await record("CREQUEST");
    const linked = await record("CLINKED");
    await createPluginAnnotations({
      conversationId: linked,
      db,
      plugin: "github",
    }).upsert({
      kind: "object",
      key: "getsentry/junior#691",
      objectType: "code_change",
      title: "Add events",
      url,
    });

    const conversations = createPluginConversations(
      testApp(),
      requester,
      "github",
      pluginRetrievalModels(),
    );

    await expect(
      conversations.search({ subject, url: url.toUpperCase() }),
    ).resolves.toEqual([expect.objectContaining({ conversationId: linked })]);
    await expect(conversations.search({ subject })).resolves.toEqual([]);
  });

  it("lets plugin tools find open Conversations about the same work by meaning", async () => {
    // GitHub builds the links of code changes.
    const { context: app } = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const record = async (input: {
      channelId: string;
      summary: string;
      title: string;
    }) => {
      const conversationId = `slack:${input.channelId}:1700000000.100000`;
      await app.stores.conversations.recordActivity({
        conversationId,
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: input.channelId,
        },
        nowMs: Date.now(),
        source: "slack",
        title: input.title,
        visibility: "public",
      });
      await storeConversationMetadataFixture(app.sql.db(), {
        conversationId,
        summary: input.summary,
        throughSeq: 1,
      });
      return conversationId;
    };
    const requester = await record({
      channelId: "CREQUEST",
      summary: "Fixing the redirectToProject spec on master.",
      title: "Master is red",
    });
    const sameWork = await record({
      channelId: "CJEST",
      summary: "Opened a pull request that fixes the redirectToProject spec.",
      title: "Jest failure in redirectToProject",
    });
    await record({
      channelId: "CLUNCH",
      summary: "The team lunch moved to Friday.",
      title: "Team lunch",
    });
    // The fake model puts text about the spec on one axis, so the query
    // matches by meaning, not by its words.
    const embedder: PluginEmbedder = {
      model: "current-embedding-model",
      provider: "vercel-ai-gateway",
      async embedTexts({ texts }) {
        return {
          dimensions: 2,
          model: "current-embedding-model",
          provider: "vercel-ai-gateway",
          vectors: texts.map((text) =>
            /redirectToProject/i.test(text) ? [1, 0] : [0, 1],
          ),
        };
      },
    };
    await runConversationEmbeddingBackfill(app, embedder);
    const rerankRequests = await mockRetrievalModels({
      rerank: (_query, document) => (/pull request/.test(document) ? 0.9 : 0.1),
    });

    // Its open pull request, and one in another repository.
    for (const [number, repository] of [
      [134001, "getsentry/sentry"],
      [9001, "getsentry/elsewhere"],
    ] as const) {
      await recordCodeChange(app.sql.db(), "github", {
        conversationIds: [sameWork],
        number,
        openedAt: new Date(),
        providerId: `${repository}#${number}`,
        repository: { name: repository, providerId: repository },
        state: "open",
        title: "fix(tests): Update the redirectToProject spec",
        updatedAt: new Date(),
      });
    }

    const conversations = createPluginConversations(app, requester, "github", {
      embedder,
      requesterUserId: async () => undefined,
      reranker: createPluginReranker(app.config, "github"),
    });

    // The requester's own tree is never a result.
    await expect(
      conversations.findRelated({
        query: "fix(tests): Update the redirectToProject spec",
        repository: "getsentry/sentry",
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        code_changes: [
          {
            ref: "getsentry/sentry#134001",
            title: "fix(tests): Update the redirectToProject spec",
            url: "https://github.com/getsentry/sentry/pull/134001",
          },
        ],
        conversation_id: sameWork,
        title: "Jest failure in redirectToProject",
      }),
    ]);
    expect(rerankRequests).toHaveLength(1);
  });
});
