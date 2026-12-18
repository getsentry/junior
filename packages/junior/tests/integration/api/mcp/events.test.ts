import { describe, expect, it } from "vitest";
import {
  connectMcpClient,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
  withModernMcpClient,
} from "../../../fixtures/mcp-http";
import {
  appendMcpMessages,
  seedMcpInboxItem,
  seedMcpThread,
} from "../../../fixtures/mcp-tools";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000100";

async function endTurn(threadId: string, turnId: string): Promise<void> {
  await testApp().stores.events.append(threadId, [
    {
      data: { type: "turn_completed", turnId, outcome: "success" },
      createdAtMs: Date.now(),
    },
  ]);
}

describe("MCP Events", () => {
  it.each(["poll", "push"] as const)(
    "sends thread.updated by %s from a getThread cursor",
    async (delivery) => {
      const { app } = await createMcpTestApp({
        allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
      });
      await seedMcpThread(testApp(), {
        threadId: THREAD_ID,
        email: MCP_TEST_VIEWER,
        title: "Viewer launch plan",
      });
      await appendMcpMessages(testApp(), THREAD_ID, [
        { messageId: "question", role: "user", text: "Is the deploy done?" },
      ]);
      const token = await connectMcpClient(
        app,
        MCP_TEST_VIEWER,
        "conversations:read",
      );

      const received = await withModernMcpClient(
        app,
        token,
        async (client, events) => {
          const state = await client.callTool({
            name: "getThread",
            arguments: { threadId: THREAD_ID },
          });
          const { cursor } = state.structuredContent as { cursor: string };
          await appendMcpMessages(testApp(), THREAD_ID, [
            {
              messageId: "answer",
              role: "assistant",
              text: "Yes, it shipped.",
            },
          ]);
          await endTurn(THREAD_ID, "turn-1");
          const subscription = await events.subscribe({
            name: "thread.updated",
            arguments: { threadId: THREAD_ID },
            cursor,
            delivery,
          });
          const data: unknown[] = [];
          for await (const event of subscription) {
            data.push(event.data);
            if (data.length === 2) break;
          }
          return data;
        },
      );

      expect(received).toEqual([
        {
          threadId: THREAD_ID,
          message: expect.objectContaining({
            messageId: "answer",
            role: "assistant",
            text: "Yes, it shipped.",
          }),
        },
        {
          threadId: THREAD_ID,
          turnEnded: { turnId: "turn-1", outcome: "succeeded" },
        },
      ]);
    },
  );

  it("refuses thread.updated for a thread that the viewer is not in", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other launch plan",
      visibility: "private",
    });
    const token = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "conversations:read",
    );

    await expect(
      withModernMcpClient(app, token, async (_client, events) =>
        events.subscribe({
          name: "thread.updated",
          arguments: { threadId: THREAD_ID },
          delivery: "poll",
        }),
      ),
    ).rejects.toThrow("Thread not found.");
  });

  it("sends inbox_item.added for an item added after the cursor", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    await seedMcpInboxItem(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Older item",
    });
    const token = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "inbox_items:read",
    );

    const received = await withModernMcpClient(
      app,
      token,
      async (_client, events) => {
        const started = await events.subscribe({
          name: "inbox_item.added",
          delivery: "poll",
        });
        const { cursor } = started;
        await started.cancel();
        const added = await seedMcpInboxItem(testApp(), {
          threadId: THREAD_ID,
          email: MCP_TEST_VIEWER,
          title: "Approve the release",
        });
        const resumed = await events.subscribe({
          name: "inbox_item.added",
          cursor,
          delivery: "poll",
        });
        for await (const event of resumed) {
          return { added: added.id, event: event.data };
        }
        return undefined;
      },
    );

    expect(received?.event).toEqual({
      item: expect.objectContaining({
        id: received?.added,
        title: "Approve the release",
        status: "open",
        canAct: true,
      }),
    });
  });
});
