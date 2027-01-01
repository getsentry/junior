import { describe, expect, it } from "vitest";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { getSpaceRoot } from "@/threads/sql/spaces";
import { createSpace } from "@/spaces/store";
import {
  connectMcpTools,
  MCP_TEST_ORIGIN,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { seedMcpThread } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

describe("searchThreads MCP tool", () => {
  it("returns only the Conversations that the viewer takes part in", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000100",
      email: MCP_TEST_VIEWER,
      title: "Viewer launch plan",
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000200",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other person's roadmap",
    });
    const call = await connectMcpTools();

    const result = await call("searchThreads");

    expect(result).toEqual({
      content: [
        { type: "text", text: JSON.stringify(result.structuredContent) },
      ],
      structuredContent: {
        threads: [
          {
            threadId: "slack:C123:1700000000.000100",
            title: "Viewer launch plan",
            kind: "thread",
            status: "idle",
            turnActive: false,
            treeState: "idle",
            watching: false,
            surface: "slack",
            deliveryPaused: false,
            startedAt: expect.any(String),
            lastSeenAt: expect.any(String),
            url: `${MCP_TEST_ORIGIN}/conversations/${encodeURIComponent("slack:C123:1700000000.000100")}`,
          },
        ],
      },
    });
  });

  it("matches the query against the viewer's Conversations only", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000300",
      email: MCP_TEST_VIEWER,
      title: "Budget review",
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000400",
      email: MCP_TEST_VIEWER,
      title: "Launch plan",
    });
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000500",
      email: MCP_TEST_OTHER_VIEWER,
      title: "Budget forecast",
    });
    const call = await connectMcpTools();

    const result = await call("searchThreads", { q: "budget" });

    expect(result.structuredContent).toEqual({
      threads: [
        expect.objectContaining({
          threadId: "slack:C123:1700000000.000300",
        }),
      ],
    });
  });

  it("labels a Space that the viewer is a member of", async () => {
    await seedMcpThread(testApp(), {
      threadId: "slack:C123:1700000000.000600",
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

    const result = await call("searchThreads", { q: "billing" });

    const { threads } = result.structuredContent as {
      threads: {
        threadId: string;
        kind: string;
        space?: unknown;
      }[];
    };
    const labels = threads.map(({ threadId, kind, space }) => ({
      threadId,
      kind,
      space,
    }));
    expect(labels).toHaveLength(2);
    expect(labels).toEqual(
      expect.arrayContaining([
        {
          threadId: lead.threadId,
          kind: "thread",
          space: { id: space.id, name: "Billing migration" },
        },
        {
          threadId: "slack:C123:1700000000.000600",
          kind: "thread",
          space: undefined,
        },
      ]),
    );
  });
});
