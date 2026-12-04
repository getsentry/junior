import { describe, expect, it } from "vitest";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace } from "@/chat/spaces/store";
import {
  connectMcpTools,
  MCP_TEST_ORIGIN,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import { seedMcpConversation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

describe("searchConversations MCP tool", () => {
  it("returns only the Conversations that the viewer takes part in", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000100",
      email: MCP_TEST_VIEWER,
      title: "Viewer launch plan",
    });
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000200",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other person's roadmap",
    });
    const call = await connectMcpTools();

    const result = await call("searchConversations");

    expect(result).toEqual({
      content: [
        { type: "text", text: JSON.stringify(result.structuredContent) },
      ],
      structuredContent: {
        conversations: [
          {
            conversationId: "slack:C123:1700000000.000100",
            title: "Viewer launch plan",
            kind: "thread",
            status: "idle",
            turnActive: false,
            treeState: "idle",
            watching: false,
            surface: "slack",
            startedAt: expect.any(String),
            lastSeenAt: expect.any(String),
            url: `${MCP_TEST_ORIGIN}/conversations/${encodeURIComponent("slack:C123:1700000000.000100")}`,
          },
        ],
      },
    });
  });

  it("matches the query against the viewer's Conversations only", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000300",
      email: MCP_TEST_VIEWER,
      title: "Budget review",
    });
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000400",
      email: MCP_TEST_VIEWER,
      title: "Launch plan",
    });
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000500",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Budget forecast",
    });
    const call = await connectMcpTools();

    const result = await call("searchConversations", { q: "budget" });

    expect(result.structuredContent).toEqual({
      conversations: [
        expect.objectContaining({
          conversationId: "slack:C123:1700000000.000300",
        }),
      ],
    });
  });

  it("labels a Space that the viewer is a member of", async () => {
    await seedMcpConversation(testApp(), {
      conversationId: "slack:C123:1700000000.000600",
      email: MCP_TEST_VIEWER,
      title: "Billing notes",
    });
    const space = await createSpace(testApp(), {
      creator: (await resolveViewerUser(testApp(), MCP_TEST_VIEWER))!,
      instructions: null,
      name: "Billing migration",
      visibility: "private",
    });
    const lead = await getSpaceRoot(testApp(), space.id);
    const call = await connectMcpTools();

    const result = await call("searchConversations", { q: "billing" });

    const { conversations } = result.structuredContent as {
      conversations: {
        conversationId: string;
        kind: string;
        space?: unknown;
      }[];
    };
    const labels = conversations.map(({ conversationId, kind, space }) => ({
      conversationId,
      kind,
      space,
    }));
    expect(labels).toHaveLength(2);
    expect(labels).toEqual(
      expect.arrayContaining([
        {
          conversationId: lead.conversationId,
          kind: "thread",
          space: { id: space.id, name: "Billing migration" },
        },
        {
          conversationId: "slack:C123:1700000000.000600",
          kind: "thread",
          space: undefined,
        },
      ]),
    );
  });

  it("nests visible Threads only when asked", async () => {
    const rootId = "slack:C123:1700000000.000600";
    const otherRootId = "slack:C123:1700000000.000700";
    await seedMcpConversation(testApp(), {
      conversationId: rootId,
      email: MCP_TEST_VIEWER,
      title: "Deploy triage",
    });
    await seedMcpConversation(testApp(), {
      conversationId: otherRootId,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other person's triage",
    });
    const store = createSqlStore(testApp().sql, testApp().state);
    const child = (
      childConversationId: string,
      parentConversationId: string,
      kind: "task" | "thread",
      title: string,
    ) =>
      store.createChild({
        childConversationId,
        kind,
        parentConversationId,
        title,
      });
    await child("agent:thread", rootId, "thread", "Read the agent logs");
    await child("agent:nested", "agent:thread", "thread", "Recheck one log");
    await child("agent:task", rootId, "task", "Count failed runs");
    await child("agent:other", otherRootId, "thread", "Other person's Thread");
    const call = await connectMcpTools();

    const plain = await call("searchConversations");
    const nested = await call("searchConversations", { includeThreads: true });

    expect(plain.structuredContent).toEqual({
      conversations: [
        expect.not.objectContaining({ threads: expect.anything() }),
      ],
    });
    // Tasks never show, and a root's access decides its Threads.
    expect(nested.structuredContent).toEqual({
      conversations: [
        expect.objectContaining({
          conversationId: rootId,
          threads: [
            expect.objectContaining({
              conversationId: "agent:thread",
              title: "Read the agent logs",
              threads: [
                expect.objectContaining({
                  conversationId: "agent:nested",
                  title: "Recheck one log",
                }),
              ],
            }),
          ],
        }),
      ],
    });
  });
});
