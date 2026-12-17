import { turnBehavior } from "@/threads/kind-behavior";
import {
  guardianAppDeps,
  proposalGuardian,
  type ProposalReviewer,
} from "../fixtures/guardian-gate";
import { describe, expect, it, vi } from "vitest";
import { MAX_THREAD_EVENT_SEQ } from "@/threads/history";
import { runCodeModeScript } from "@/chat/codemode/bridge";
import { createToolActionReview } from "@/chat/guardian/gate";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { planToolExposure } from "@/chat/tool-exposure";
import { createToolPipeline } from "@/chat/tool-support/pi-tool-adapter";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const CURRENT_THREAD_ID = "slack:C123:1700000000.100000";
const CODEMODE_CALL_ID = "call-codemode";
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

async function runScript(source: string) {
  const review = vi.fn<ProposalReviewer["review"]>(async () => ({
    decision: "allow",
    reason: "Read-only lookup.",
    rule: "none",
  }));
  const actionReview = createToolActionReview({
    context: {
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      threadId: CURRENT_THREAD_ID,
      ...guardianAppDeps(testApp(), CURRENT_THREAD_ID),
      source: SOURCE,
      userIntent: () => "What was the checksum in the earlier deploy log?",
    },
    onFatal: () => undefined,
    onDecision: async () => undefined,
    guardian: (batch) => proposalGuardian({ review }, batch),
  });
  let toolCalls = 0;
  const { scriptTools } = planToolExposure(
    createTools([], {}, context(), { toolState: createToolState() }),
  );
  const result = await runCodeModeScript({
    maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
    countToolCall: () => ++toolCalls,
    modelOnlyTools: [],
    pipeline: createToolPipeline(testApp(), {
      actionReview,
      catalogTools: {},
      threadPrivacy: "public",
      sandbox: new SkillSandbox([], []),
      spanContext: {},
    }),
    source,
    toolCallId: CODEMODE_CALL_ID,
    tools: scriptTools,
  });
  return result;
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

    const result = await runScript(`
      const pages = [];
      let offset = 0;
      while (true) {
        const page = await tools.readThreadEvent({
          seq: ${toolResult!.seq},
          offset,
          limit: 15000,
        });
        pages.push(page);
        if (!page.has_more) break;
        offset += page.text.length;
      }
      const whole = await tools.readThreadEvent({ seq: ${toolResult!.seq} });
      return {
        first: { ...pages[0], text: undefined },
        pageCount: pages.length,
        text: pages.map((page) => page.text).join(""),
        whole: { hasMore: whole.has_more, text: whole.text },
      };
    `);

    expect(result.ok).toBe(true);
    const value = result.value as {
      first: Record<string, unknown>;
      pageCount: number;
      text: string;
      whole: { hasMore: boolean; text: string };
    };
    expect(value.text).toBe(log);
    expect(value.whole).toEqual({ hasMore: false, text: log });
    expect(value.pageCount).toBe(Math.ceil(log.length / 15_000));
    expect(value.first).toMatchObject({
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

    const missing = await runScript(`
      try {
        await tools.readThreadEvent({ seq: 999 });
      } catch (error) {
        return error.message;
      }
    `);
    expect(missing.value).toContain(
      `Thread event not found: seq 999 in ${CURRENT_THREAD_ID}`,
    );

    const pastColumn = await runScript(`
      try {
        await tools.readThreadEvent({ seq: ${Number.MAX_SAFE_INTEGER} });
      } catch (error) {
        return error.message;
      }
    `);
    expect(pastColumn.value).toContain("Invalid tool arguments: seq");
    const atColumnMax = await runScript(`
      try {
        await tools.readThreadEvent({ seq: ${MAX_THREAD_EVENT_SEQ} });
      } catch (error) {
        return error.message;
      }
    `);
    expect(atColumnMax.value).toContain(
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

    const result = await runScript(`
      try {
        return await tools.readThreadEvent({
          thread_id: ${JSON.stringify(privateThreadId)},
          seq: ${message!.seq},
        });
      } catch (error) {
        return error.message;
      }
    `);

    expect(result.value).toContain(
      `Thread events are not accessible: ${privateThreadId}`,
    );
    expect(JSON.stringify(result)).not.toContain("private text");
  });
});
