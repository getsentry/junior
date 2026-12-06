import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { decideReply } from "@/chat/services/assistant-reply";

function assistant(text: string, withToolCall = false): AssistantMessage {
  return {
    role: "assistant",
    content: [
      { type: "text", text },
      ...(withToolCall
        ? [
            {
              type: "toolCall" as const,
              id: "call-1",
              name: "bash",
              arguments: {},
            },
          ]
        : []),
    ],
    api: "responses",
    provider: "openai",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  };
}

describe("assistant reply", () => {
  it("returns visible text without thinking content", () => {
    expect(
      decideReply(
        assistant("<thinking>private reasoning</thinking>Visible answer."),
      ),
    ).toEqual({ kind: "deliver", text: "Visible answer." });
  });

  it("keeps thinking tags inside fenced code, also in a list item", () => {
    const text = [
      "<thinking>private</thinking>Use the tag:",
      "",
      "1. Wrap it:",
      "   ~~~xml",
      "   <thinking>example tag</thinking>",
      "   ~~~",
    ].join("\n");

    expect(decideReply(assistant(text))).toEqual({
      kind: "deliver",
      text: text.replace("<thinking>private</thinking>", ""),
    });
  });

  it("keeps thinking text inside a closed fence in a quote", () => {
    const text = "> ```\n> <thinking>example</thinking>\n> ```";
    expect(decideReply(assistant(text))).toEqual({ kind: "deliver", text });
  });

  it("keeps text with no closed thinking block as written, only trimmed", () => {
    const text =
      "Run this:\n\n```sh\npnpm test\n```\n\n<think>not the tag</think>\n<thinking>never closed";
    expect(decideReply(assistant(`\n${text}  \n`))).toEqual({
      kind: "deliver",
      text,
    });
  });

  it("removes a thinking tag written in any case", () => {
    expect(
      decideReply(assistant("<THINKING>private</Thinking>Visible.")),
    ).toEqual({ kind: "deliver", text: "Visible." });
  });

  it("removes thinking after a fence with no closing line", () => {
    expect(
      decideReply(
        assistant("Run this:\n```sh\npnpm test\n<thinking>private</thinking>"),
      ),
    ).toEqual({ kind: "deliver", text: "Run this:\n```sh\npnpm test" });
  });

  it("suppresses a legacy marker reply and tool-call messages", () => {
    expect(decideReply(assistant("[[NO_REPLY]]"))).toEqual({
      kind: "suppress",
    });
    expect(decideReply(assistant(" [[QUIET]]\n"))).toEqual({
      kind: "suppress",
    });
    const trailing = "Done. [[NO_REPLY]]";
    expect(decideReply(assistant(trailing))).toEqual({
      kind: "deliver",
      text: trailing,
    });
    expect(decideReply(assistant("Let me do that now.", true))).toEqual({
      kind: "suppress",
    });
  });

  it("delivers nonempty tool-free text without interpreting it", () => {
    const text = `\`\`\`json
{"type":"tool_call","name":"example","input":{}}
\`\`\`

Should I proceed with the real call?`;
    expect(decideReply(assistant(text))).toEqual({
      kind: "deliver",
      text,
    });
  });
});
