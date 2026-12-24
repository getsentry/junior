import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  pendingSegments,
  renderSegment,
  sourceEntries,
} from "@/chat/distillation/history";
import type { AgentHistoryEntry } from "@/core/history/read";
import {
  CONTEXT_PROVENANCE,
  historyItemFromPiMessage,
} from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";

const MODEL = "anthropic/claude-opus-5.5";
const TURN = "turn-1";
const IMAGE: ImageContent = {
  type: "image",
  data: "aW1hZ2U=",
  mimeType: "image/png",
};
const LATE_PAIRS = 8;

function text(value: string): TextContent {
  return { type: "text", text: value };
}

function call(...ids: string[]): PiMessage {
  return {
    role: "assistant",
    content: ids.map((id) => ({
      type: "toolCall",
      id,
      name: "bash",
      arguments: { id },
    })),
    api: "anthropic-messages",
    provider: "anthropic",
    model: MODEL,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 0,
  };
}

function result(
  id: string,
  content: (TextContent | ImageContent)[],
): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "bash",
    content,
    isError: false,
    timestamp: 0,
  };
}

function laterWork(): PiMessage[] {
  return Array.from({ length: LATE_PAIRS }, (_, index) => {
    const id = `late-${index}`;
    return [call(id), result(id, [text(`${id} ${"x".repeat(25_000)}`)])];
  }).flat();
}

function observed(messages: PiMessage[]): string[] {
  const entries: AgentHistoryEntry[] = messages.map((message, index) => ({
    message,
    item: historyItemFromPiMessage(message, CONTEXT_PROVENANCE),
    seq: index + 10,
    turnId: TURN,
  }));
  return pendingSegments(sourceEntries(entries, TURN, -1, MODEL)).map(
    renderSegment,
  );
}

describe("distillation segments", () => {
  it.each([
    {
      name: "an image in a tool result",
      messages: [call("shot"), result("shot", [text("before"), IMAGE])],
      marks: ["before", "[Image not read: seq 11]"],
    },
    {
      name: "an image in a user message",
      messages: [
        {
          role: "user" as const,
          content: [text("See this."), IMAGE],
          timestamp: 0,
        },
      ],
      marks: ["See this.", "[Image not read: seq 10]"],
    },
    {
      name: "an oversized tool result",
      messages: [
        call("log"),
        result("log", [text(`first line ${"y".repeat(100_000)} last line`)]),
      ],
      marks: [
        "first line",
        "chars not read. Full text: readThreadEvent({ seq: 11 })]",
        "last line",
      ],
    },
    {
      name: "parallel tool results that are together too large",
      messages: [
        call("one", "two"),
        result("one", [text(`one ${"y".repeat(30_000)}`)]),
        result("two", [text(`two ${"z".repeat(30_000)}`)]),
      ],
      marks: ["y".repeat(30_000), "z".repeat(30_000)],
    },
  ])("continues past $name", ({ messages, marks }) => {
    const segments = observed([...messages, ...laterWork()]).join("\n");

    for (const mark of marks) expect(segments).toContain(mark);
    expect(segments).toContain("late-0");
  });

  it("stops before content that it cannot name", () => {
    const unknown = JSON.parse(
      JSON.stringify(result("odd", [text("odd")])).replace(
        '"type":"text"',
        '"type":"video"',
      ),
    );

    expect(
      observed([...laterWork(), call("odd"), unknown, ...laterWork()]).join(),
    ).not.toContain("(odd)");
    expect(observed([call("odd"), unknown, ...laterWork()])).toEqual([]);
  });
});
