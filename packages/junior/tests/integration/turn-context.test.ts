import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { addConversationNote } from "@/chat/conversations/notes";
import { changeTodos } from "@/chat/todos/store";
import {
  modelCalls,
  modelRejected,
  setModelReplies,
  type ModelCall,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  instructionText,
  turnContextText,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { sendCallReply, sendTool } from "../fixtures/turn-engine";

let harness: TurnHarness;

afterEach(async () => {
  await harness.close();
});

function reply(text: string) {
  return createAssistantMessage({ type: "text", text });
}

// The texts of a model request's user messages, oldest first.
function userTexts(call: ModelCall | undefined): string[] {
  return (call?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.parts.map((part) => part.text ?? "").join(""));
}

// The Turn context blocks of a model request, oldest first.
function contextBlocks(call: ModelCall | undefined): string[] {
  return userTexts(call).filter((text) =>
    text.startsWith("<runtime-turn-context>"),
  );
}

describe("the Turn context of a core Turn", () => {
  it("comes before the person's input, which is a current instruction", async () => {
    harness = await createTurnHarness();
    await setModelReplies([reply("Three.")]);
    await harness.send({ text: "How many Turns?" });

    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(call?.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "user",
    ]);
    expect(userTexts(call)).toEqual([
      turnContextText(
        "<turn-input>",
        "<context>",
        `gen_ai.conversation.id: ${harness.conversationId}`,
      ),
      instructionText("How many Turns?"),
    ]);
  });

  it("shows a note saved between two Turns to the second Turn only", async () => {
    harness = await createTurnHarness();
    await setModelReplies([reply("One."), reply("Two."), reply("Three.")]);
    const first = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    // A note takes its time from the app's clock, and a Turn its start from
    // the database's. The test clock runs up to a minute off the database's,
    // so the note takes the first Turn's end, which is between the starts.
    const { endedAt } = await harness.turn(first.turnId);
    await addConversationNote({
      conversationId: harness.conversationId,
      createdAtMs: endedAt!.getTime(),
      key: randomUUID(),
      text: "The deploy finished.",
    });

    await harness.send({ text: "And now?" });
    await harness.runUntilIdle();
    await harness.send({ text: "And now?" });
    await harness.runUntilIdle();

    const calls = await modelCalls();
    const latest = calls.map((call) => contextBlocks(call).at(-1));
    expect(latest).toEqual([
      expect.not.stringContaining("The deploy finished."),
      turnContextText("<conversation-notes>", "- The deploy finished."),
      expect.not.stringContaining("<conversation-notes>"),
    ]);
    // The session context goes only in the first Turn's block.
    expect(latest[0]).toContain("<context>");
    expect(latest[1]).not.toContain("<context>");
  });

  it("tells the next Turn that the previous Turn failed", async () => {
    harness = await createTurnHarness();
    await setModelReplies([modelRejected(), reply("Three.")]);
    const failed = await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    await expect(harness.turn(failed.turnId)).resolves.toMatchObject({
      state: "failed",
    });

    await harness.send({ text: "Are you there?" });
    await harness.runUntilIdle();

    const calls = await modelCalls();
    expect(contextBlocks(calls.at(-1)).at(-1)).toEqual(
      turnContextText(
        "<conversation-notes>",
        "- Your previous turn failed before it finished. The person may have seen an error reply or no reply. Error reference: event_id=",
      ),
    );
  });

  it("shows an open To-do review once, so plugins see their earlier contributions", async () => {
    harness = await createTurnHarness();
    await setModelReplies(
      Array.from({ length: 5 }, (_, index) => reply(`Reply ${index + 1}.`)),
    );
    await changeTodos(harness.engineCtx.executor, {
      conversationId: harness.conversationId,
      nowMs: Date.now(),
      change: {
        add: [
          {
            title: "Draft the brief",
            status: "open",
            assignee: { conversationId: harness.conversationId },
          },
        ],
        update: [],
        remove: [],
      },
    });

    for (let index = 0; index < 5; index += 1) {
      await harness.send({ text: `Request ${index + 1}.` });
      await harness.runUntilIdle();
    }

    // The review comes back after three inputs with no To-do in history. A
    // Turn context that history did not read as one would count as an input
    // and show no To-do, so the review would come earlier and repeat.
    const calls = await modelCalls();
    expect(
      calls.map((call) =>
        contextBlocks(call).at(-1)?.includes("These To-dos are still open."),
      ),
    ).toEqual([false, false, false, true, false]);
  });

  it("is not added again in the step after a tool call", async () => {
    harness = await createTurnHarness({ tools: [sendTool([])] });
    await setModelReplies([sendCallReply(), reply("Sent.")]);
    await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    const [, afterTool] = await modelCalls();
    expect(userTexts(afterTool)).toEqual([
      turnContextText("<turn-input>"),
      instructionText("Send it."),
    ]);
  });
});
