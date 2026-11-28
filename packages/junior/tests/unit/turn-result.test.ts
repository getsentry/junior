import { describe, expect, it } from "vitest";
import { buildTurnResult } from "@/chat/services/turn-result";

describe("buildTurnResult", () => {
  it("requires a completed answer after a progress message and tool result", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Let me go check the latest articles and compare them.",
            },
          ],
        },
        {
          role: "toolResult",
          toolName: "webSearch",
          isError: false,
          content: [{ type: "text", text: "search results" }],
        },
      ],
      userInput: "Pull the latest blog post and compare related articles",
      toolCalls: ["webSearch"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.diagnostics.outcome).toBe("execution_failure");
    expect(reply.diagnostics.usedPrimaryText).toBe(false);
  });

  it("uses a blocked report as the result of a run without text", () => {
    const missing = "Write access to getsentry/junior. Ask the user.";
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "reportBlocked",
              arguments: { missing },
            },
          ],
        },
        {
          role: "toolResult",
          toolName: "reportBlocked",
          isError: false,
          content: [{ type: "text", text: missing }],
          details: { missing },
        },
      ],
      userInput: "Push the fix to getsentry/junior",
      toolCalls: ["reportBlocked"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.blocked).toEqual({ missing });
    expect(reply.diagnostics.outcome).toBe("success");
  });

  it("requires completed output after a user-visible tool call", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "I attached the requested file." },
            {
              type: "toolCall",
              id: "call-1",
              name: "sendFiles",
              arguments: { files: [{ path: "/tmp/report.pdf" }] },
            },
          ],
        },
        {
          role: "toolResult",
          toolName: "sendFiles",
          isError: false,
          content: [{ type: "text", text: "uploaded file" }],
        },
      ],
      userInput: "Share the report here",
      toolCalls: ["sendFiles"],
      generatedFileCount: 1,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.diagnostics.outcome).toBe("execution_failure");
    expect(reply.diagnostics.usedPrimaryText).toBe(false);
  });

  it("uses only terminal assistant text after tool results", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "Let me check that." }],
        },
        {
          role: "toolResult",
          toolName: "webSearch",
          isError: false,
          content: [{ type: "text", text: "search results" }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Here is the actual summary." }],
          stopReason: "stop",
        },
      ],
      userInput: "Pull the latest blog post and compare related articles",
      toolCalls: ["webSearch"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("Here is the actual summary.");
    expect(reply.diagnostics.outcome).toBe("success");
    expect(reply.diagnostics.usedPrimaryText).toBe(true);
  });

  it("returns only terminal assistant text after steered user messages", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "first request" }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Initial answer." }],
          stopReason: "stop",
        },
        {
          role: "user",
          content: [{ type: "text", text: "actually do this instead" }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Updated answer." }],
          stopReason: "stop",
        },
      ],
      userInput: "first request",
      toolCalls: [],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("Updated answer.");
    expect(reply.diagnostics.outcome).toBe("success");
    expect(reply.diagnostics.assistantMessageCount).toBe(2);
  });

  it("removes leaked thinking blocks from terminal assistant text", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "private reasoning" },
            {
              type: "text",
              text: [
                "<thinking>",
                "I should not show this in Slack.",
                "</thinking>",
                "Visible answer.",
                "",
                "```xml",
                "<thinking>example tag</thinking>",
                "```",
              ].join("\n"),
            },
          ],
          stopReason: "stop",
        },
      ],
      userInput: "Do the thing",
      toolCalls: [],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe(
      [
        "Visible answer.",
        "",
        "```xml",
        "<thinking>example tag</thinking>",
        "```",
      ].join("\n"),
    );
    expect(reply.diagnostics.outcome).toBe("success");
    expect(reply.diagnostics.usedPrimaryText).toBe(true);
  });

  it("treats terminal provider errors without text as provider errors", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "toolResult",
          toolName: "bash",
          isError: false,
          stdout: "ok",
        },
        {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "Anthropic stream ended before message_stop",
        },
      ],
      userInput: "Do the thing",
      toolCalls: ["bash"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.diagnostics.outcome).toBe("provider_error");
    expect(reply.diagnostics.errorMessage).toBe(
      "Anthropic stream ended before message_stop",
    );
    expect(reply.diagnostics.usedPrimaryText).toBe(false);
  });

  it("treats a provider refusal as a content policy block", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [],
          stopReason: "error",
          rawStopReason: "refusal",
          errorMessage: "Cyber safeguards flagged this message.",
        },
      ],
      userInput: "Do the thing",
      toolCalls: [],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.diagnostics.outcome).toBe("provider_error");
    expect(reply.diagnostics.providerError).toMatchObject({
      kind: "content_policy",
      retryable: false,
    });
  });

  it("keeps thread text when a turn adds a reaction and returns real text", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "toolResult",
          toolName: "addReaction",
          isError: false,
          content: [{ type: "text", text: "reaction added" }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Handled it." }],
          stopReason: "stop",
        },
      ],
      userInput: "react and confirm",
      toolCalls: ["addReaction"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("Handled it.");
    expect(reply.diagnostics.outcome).toBe("success");
    expect(reply.diagnostics.usedPrimaryText).toBe(true);
  });

  it("does not treat a tool-call terminal tail as intentional no-reply", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "bash",
              arguments: {},
            },
          ],
          stopReason: "toolUse",
        },
      ],
      userInput: "run a command",
      toolCalls: ["bash"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.diagnostics.outcome).toBe("execution_failure");
  });

  it("posts nothing after a noReply call, even when text follows it", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "toolResult",
          toolName: "noReply",
          isError: false,
          content: [{ type: "text", text: "{}" }],
          details: { note: "Checks still pending." },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Checks are still pending." }],
          stopReason: "stop",
        },
      ],
      userInput: "check suite passed",
      toolCalls: ["noReply"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.noReply).toEqual({ note: "Checks still pending." });
    expect(reply.diagnostics.outcome).toBe("success");
  });

  it("ends waiting on an answer when a tool asked a person", () => {
    const asked = {
      role: "toolResult",
      toolName: "askUserQuestion",
      isError: false,
      content: [{ type: "text", text: "{}" }],
      details: { awaits_answer: true, item: { id: "item-1" } },
    };
    const noReply = {
      role: "toolResult",
      toolName: "noReply",
      isError: false,
      content: [{ type: "text", text: "{}" }],
      details: {},
    };
    const result = (newMessages: unknown[]) =>
      buildTurnResult({
        newMessages,
        userInput: "Ship it?",
        toolCalls: ["askUserQuestion", "noReply"],
        generatedFileCount: 0,
        shouldTrace: false,
        modelId: "test-model",
        reasoningLevel: "medium",
      });

    expect(result([asked, noReply]).awaitingAnswer).toBe(true);
    expect(
      result([{ ...asked, isError: true }, noReply]).awaitingAnswer,
    ).toBeUndefined();
    expect(result([noReply]).awaitingAnswer).toBeUndefined();
  });

  it("keeps a legacy marker reply silent when side-effect tools also ran", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "toolResult",
          toolName: "sendFiles",
          isError: false,
          content: [{ type: "text", text: "posted in thread" }],
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "[[NO_REPLY]]" }],
          stopReason: "stop",
        },
      ],
      userInput: "share this here without extra commentary",
      toolCalls: ["sendFiles"],
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("");
    expect(reply.diagnostics.outcome).toBe("success");
  });

  it("does not correct attachment claims after sendFiles sends files", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "toolResult",
          toolName: "sendFiles",
          isError: false,
          content: [{ type: "text", text: "uploaded file" }],
          details: {
            attachment_refs: [{ id: "att-1", filename: "chart.png" }],
          },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "Here's the image." }],
          stopReason: "stop",
        },
      ],
      userInput: "attach it here",
      toolCalls: ["sendFiles"],
      generatedFileCount: 1,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
    });

    expect(reply.text).toBe("Here's the image.");
    expect(reply.diagnostics.outcome).toBe("success");
  });

  it("preserves structured timing and usage diagnostics", () => {
    const reply = buildTurnResult({
      newMessages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          stopReason: "stop",
        },
      ],
      userInput: "Do the thing",
      toolCalls: [],
      durationMs: 1532,
      generatedFileCount: 0,
      shouldTrace: false,
      modelId: "test-model",
      reasoningLevel: "medium",
      usage: {
        inputTokens: 321,
        outputTokens: 144,
        totalTokens: 465,
      },
    });

    expect(reply.diagnostics.durationMs).toBe(1532);
    expect(reply.diagnostics.usage).toEqual({
      inputTokens: 321,
      outputTokens: 144,
      totalTokens: 465,
    });
  });
});
