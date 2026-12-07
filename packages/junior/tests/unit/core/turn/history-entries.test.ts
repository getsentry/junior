import { describe, expect, it } from "vitest";
import { contextProvenance } from "@/chat/conversations/provenance";
import type { PromptMessage } from "@/core/prompt/assemble";
import { promptHistoryEntries } from "@/core/turn/history-entries";

const turn = { turnId: "turn-1", stepSeq: 2 };

function fragmentMessage(fragment: string, text: string): PromptMessage {
  return {
    source: "fragment",
    fragment,
    message: { role: "user", content: text, timestamp: 1 },
    events: [],
  };
}

function inputMessage(inputId: string, text: string): PromptMessage {
  return {
    source: "input",
    inputIds: [inputId],
    message: { role: "user", content: text, timestamp: 1 },
    provenance: contextProvenance,
  };
}

describe("promptHistoryEntries", () => {
  it("keeps a fragment's key when a retry of the step leaves out the read inputs", () => {
    const keys = (prompt: PromptMessage[]) =>
      promptHistoryEntries(turn, prompt).map((entry) => entry.idempotencyKey);

    const first = keys([
      fragmentMessage("turn-context", "Turn context"),
      inputMessage("input-1", "Hello"),
      fragmentMessage("resume-note", "The wait cleared."),
    ]);
    const retry = keys([fragmentMessage("resume-note", "The wait cleared.")]);

    expect(retry).toEqual([first[2]]);
  });
});
