import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  pendingSegments,
  renderSegment,
  sourceEntries,
} from "@/chat/distillation/history";
import type { PiMessage } from "@/core/model/pi-messages";

const MODEL = "anthropic/claude-opus-5.5";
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
  const entries = messages.map((message, index) => ({
    message,
    seq: index + 10,
  }));
  return pendingSegments(sourceEntries({ entries, modelId: MODEL })).map(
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

  it("ends segments at Turn ends, joins short Turns and splits long ones", () => {
    const turn = (name: string, chars: number, results = 1): PiMessage[] => [
      { role: "user", content: [text(`ask ${name}`)], timestamp: 0 },
      ...Array.from({ length: results }, (_, index) => [
        call(`${name}-${index}`),
        result(`${name}-${index}`, [text("x".repeat(chars))]),
      ]).flat(),
      Object.assign(call(), { content: [text(`done ${name}`)] }),
    ];
    const ends = observed([
      ...turn("one", 12_000),
      ...turn("two", 30_000),
      ...turn("three", 50_000),
      ...turn("four", 30_000, 6),
      ...turn("five", 3_000),
    ]).map((segment) => segment.split("\n\n").at(-1)!);

    expect(ends[0]).toContain("done two");
    expect(ends[1]).toContain("done three");
    expect(ends[2]).toContain("tool result (bash, call four-");
    expect(ends.at(-1)).toContain("done four");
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
