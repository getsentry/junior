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
  deliverMcpFile,
  seedMcpInboxItem,
  seedMcpThread,
} from "../../../fixtures/mcp-tools";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "slack:C123:1700000000.000100";
const OTHER_THREAD_ID = "slack:C123:1700000000.000200";

async function endTurn(threadId: string, turnId: string): Promise<void> {
  await testApp().stores.events.append(threadId, [
    {
      data: { type: "turn_completed", turnId, outcome: "success" },
      createdAtMs: Date.now(),
    },
  ]);
}

describe("MCP Events", () => {
  it("lists only the events that the token's scopes allow, by poll", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const token = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "conversations:read",
    );

    const listed = await withModernMcpClient(app, token, (_client, events) =>
      events.list(),
    );

    expect(
      listed.events.map(({ name, delivery }) => ({ name, delivery })),
    ).toEqual([{ name: "thread.updated", delivery: ["poll"] }]);
  });

  it("sends thread.updated from a getThread cursor", async () => {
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
          delivery: "poll",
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
  });

  it("sends thread.updated for a file that Junior sends before its reply", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Viewer launch plan",
    });
    await appendMcpMessages(testApp(), THREAD_ID, [
      { messageId: "question", role: "user", text: "Send me the patch." },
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
        await deliverMcpFile(testApp(), THREAD_ID, "fix.patch");
        await endTurn(THREAD_ID, "turn-1");
        const subscription = await events.subscribe({
          name: "thread.updated",
          arguments: { threadId: THREAD_ID },
          cursor,
          delivery: "poll",
        });
        for await (const event of subscription) return event.data;
        return undefined;
      },
    );

    expect(received).toEqual({
      threadId: THREAD_ID,
      message: expect.objectContaining({
        role: "assistant",
        attachments: [
          { bytes: 42, contentType: "text/x-diff", filename: "fix.patch" },
        ],
      }),
    });
  });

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
    ).rejects.toThrow("You cannot read this thread.");
  });

  it("sends inbox_item.added for items that the viewer can see, including late commits", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    await seedMcpThread(testApp(), {
      threadId: OTHER_THREAD_ID,
      email: MCP_TEST_OTHER_VIEWER,
      title: "Other review",
      visibility: "private",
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
        await seedMcpInboxItem(testApp(), {
          threadId: OTHER_THREAD_ID,
          email: MCP_TEST_OTHER_VIEWER,
          title: "Other person's item",
        });
        await seedMcpInboxItem(testApp(), {
          threadId: THREAD_ID,
          email: MCP_TEST_VIEWER,
          title: "Approve the release",
        });
        await seedMcpInboxItem(testApp(), {
          threadId: THREAD_ID,
          email: MCP_TEST_VIEWER,
          title: "Committed late",
          createdAtMs: Date.now() - 60_000,
        });
        const resumed = await events.subscribe({
          name: "inbox_item.added",
          cursor,
          delivery: "poll",
        });
        const titles: string[] = [];
        for await (const event of resumed) {
          titles.push((event.data as { item: { title: string } }).item.title);
          if (titles.length === 2) break;
        }
        return titles;
      },
    );

    expect(received).toEqual(["Committed late", "Approve the release"]);
  });

  it("sends every inbox_item.added once across pages", async () => {
    const { app } = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    await seedMcpThread(testApp(), {
      threadId: THREAD_ID,
      email: MCP_TEST_VIEWER,
      title: "Release review",
    });
    const token = await connectMcpClient(
      app,
      MCP_TEST_VIEWER,
      "inbox_items:read",
    );
    const titles = Array.from({ length: 55 }, (_, index) => `Item ${index}`);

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
        for (const title of titles) {
          await seedMcpInboxItem(testApp(), {
            threadId: THREAD_ID,
            email: MCP_TEST_VIEWER,
            title,
          });
        }
        const resumed = await events.subscribe({
          name: "inbox_item.added",
          cursor,
          delivery: "poll",
        });
        const seen: string[] = [];
        for await (const event of resumed) {
          seen.push((event.data as { item: { title: string } }).item.title);
          if (seen.length === titles.length) break;
        }
        return seen;
      },
    );

    expect([...received].sort()).toEqual([...titles].sort());
  });
});
