import { describe, expect, it } from "vitest";
import { MAX_THREAD_EVENT_SEQ } from "@/threads/history";
import { turnBehavior } from "@/threads/kind-behavior";
import { prepareCatalogToolCall } from "@/chat/tool-support/catalog-tool-call";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createReadThreadEventTool } from "@/chat/tools/read-thread-event";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const CURRENT_THREAD_ID = "slack:C123:1700000000.100000";
const SOURCE = { kind: "scheduled_automation" } as const;

function context(): ToolRuntimeContext {
  return {
    app: testApp(),
    turnTools: rootTurnTools,
    threadId: CURRENT_THREAD_ID,
    destination: { platform: "slack", teamId: "T123", channelId: "C123" },
    location: {
      id: "location:T123:C123",
      provider: "slack",
      teamId: "T123",
      channelId: "C123",
      threadTs: "1700000000.100000",
    },
    source: SOURCE,
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    workspace: {} as ToolRuntimeContext["workspace"],
  };
}

type EventPage = {
  text: string;
  has_more: boolean;
  [field: string]: unknown;
};

async function readEvent(args: Record<string, unknown>): Promise<EventPage> {
  const tool = createReadThreadEventTool(context());
  const prepared = prepareCatalogToolCall(
    { arguments: args, definition: tool, toolName: "readThreadEvent" },
    "codemode",
  );
  return (await tool.execute!(prepared.arguments, {})) as EventPage;
}

async function readError(args: Record<string, unknown>): Promise<string> {
  return await readEvent(args).then(
    () => "",
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}

async function recordSlackThread(args: {
  channelId: string;
  threadId: string;
  visibility: "private" | "public";
}) {
  await testApp().stores.threads.recordActivity({
    threadId: args.threadId,
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: args.channelId,
    },
    nowMs: 1,
    source: "slack",
    visibility: args.visibility,
  });
}

describe("readThreadEvent", () => {
  it("reads a large tool result from a replaced history version", async () => {
    await recordSlackThread({
      channelId: "C123",
      threadId: CURRENT_THREAD_ID,
      visibility: "public",
    });
    const log = Array.from(
      { length: 1_500 },
      (_, index) => `step ${index} checksum ${(index * 7_919).toString(16)}`,
    ).join("\n");
    const events = testApp().stores.events;
    const [toolResult] = await events.append(CURRENT_THREAD_ID, [
      {
        createdAtMs: 1,
        data: {
          type: "tool_result",
          toolCallId: "call-bash",
          toolName: "bash",
          isError: false,
          content: [{ type: "text", text: log }],
          timestamp: 1,
        },
      },
    ]);
    await events.replaceHistory(CURRENT_THREAD_ID, {
      createdAtMs: 2,
      data: {
        type: "compaction",
        modelId: "test/model",
        summary: "Ran a deploy.",
        replacementHistory: [],
      },
    });
    expect(await events.loadCurrentHistoryVersion(CURRENT_THREAD_ID)).toBe(
      toolResult!.historyVersion + 1,
    );

    const pages: EventPage[] = [];
    let offset = 0;
    while (true) {
      const page = await readEvent({
        seq: toolResult!.seq,
        offset,
        limit: 15000,
      });
      pages.push(page);
      if (!page.has_more) break;
      offset += page.text.length;
    }
    const whole = await readEvent({ seq: toolResult!.seq });

    expect(pages.map((page) => page.text).join("")).toBe(log);
    expect({ hasMore: whole.has_more, text: whole.text }).toEqual({
      hasMore: false,
      text: log,
    });
    expect(pages).toHaveLength(Math.ceil(log.length / 15_000));
    expect({ ...pages[0], text: undefined }).toMatchObject({
      thread_id: CURRENT_THREAD_ID,
      seq: toolResult!.seq,
      history_version: toolResult!.historyVersion,
      type: "tool_result",
      tool_name: "bash",
      is_error: false,
      offset: 0,
      total_chars: log.length,
      has_more: true,
    });

    expect(await readError({ seq: 999 })).toContain(
      `Thread event not found: seq 999 in ${CURRENT_THREAD_ID}`,
    );
    expect(await readError({ seq: Number.MAX_SAFE_INTEGER })).toContain(
      "Invalid tool arguments: seq",
    );
    expect(await readError({ seq: MAX_THREAD_EVENT_SEQ })).toContain(
      `Thread event not found: seq ${MAX_THREAD_EVENT_SEQ}`,
    );
  });

  it("refuses events of a private conversation outside the current tree", async () => {
    await recordSlackThread({
      channelId: "C123",
      threadId: CURRENT_THREAD_ID,
      visibility: "public",
    });
    const privateThreadId = "slack:D999:1700000000.300000";
    await recordSlackThread({
      channelId: "D999",
      threadId: privateThreadId,
      visibility: "private",
    });
    const [message] = await testApp().stores.events.append(privateThreadId, [
      {
        createdAtMs: 1,
        data: {
          type: "message",
          messageId: "m-1",
          role: "user",
          text: "private text",
        },
      },
    ]);

    const error = await readError({
      thread_id: privateThreadId,
      seq: message!.seq,
    });

    expect(error).toContain(
      `Thread events are not accessible: ${privateThreadId}`,
    );
    expect(error).not.toContain("private text");
  });
});
