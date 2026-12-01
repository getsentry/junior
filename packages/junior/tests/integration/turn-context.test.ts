import { randomUUID } from "node:crypto";
import {
  createEventSource,
  createLocalSource,
} from "@sentry/junior-plugin-api";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { addConversationNote } from "@/chat/conversations/notes";
import { changeTodos } from "@/chat/todos/store";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import {
  modelCalls,
  modelRejected,
  setModelReplies,
  type ModelCall,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { mockEmbeddings } from "../fixtures/retrieval-models";
import {
  ACTOR,
  createTurnHarness,
  hostTurnTools,
  instructionText,
  ONE_STEP_LEASE_MS,
  turnContextText,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { sendCallReply, sendTool } from "../fixtures/turn-engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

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
    harness = await createTurnHarness(testApp());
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
      turnContextText("<context>", "slack.conversation.type: public_channel"),
      instructionText("How many Turns?"),
    ]);
    // Main states the sender only in Thread and Automation Turns.
    expect(contextBlocks(call)[0]).not.toContain("<turn-input>");
    // Main's runtime facts have no Conversation id.
    expect(contextBlocks(call)[0]).not.toContain("gen_ai.conversation.id");
  });

  it("wraps local CLI input as an instruction with no author, as main does", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([reply("Hi.")]);
    await harness.send({
      text: "Hello from the terminal.",
      source: createLocalSource("local:cli:chat"),
    });

    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(userTexts(call)).toEqual([
      turnContextText(),
      "<current-instruction>\nHello from the terminal.\n</current-instruction>",
    ]);
  });

  it("shows a note saved between two Turns to the second Turn only", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([reply("One."), reply("Two."), reply("Three.")]);
    await harness.send({ text: "How many Turns?" });
    await harness.runUntilIdle();
    await addConversationNote(testApp(), {
      conversationId: harness.conversationId,
      createdAtMs: Date.now(),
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
    harness = await createTurnHarness(testApp());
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
    harness = await createTurnHarness(testApp());
    await setModelReplies(
      Array.from({ length: 5 }, (_, index) => reply(`Reply ${index + 1}.`)),
    );
    await changeTodos(testApp(), harness.engineCtx.executor, {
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
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
    });
    await setModelReplies([sendCallReply(), reply("Sent.")]);
    await harness.send({ text: "Send it." });

    await harness.runUntilIdle();

    const [, afterTool] = await modelCalls();
    expect(userTexts(afterTool)).toEqual([
      turnContextText(),
      instructionText("Send it."),
    ]);
  });

  it("shows the notes once, also when an input arrives in the running Turn", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([sendCallReply(), reply("Sent.")]);
    await addConversationNote(testApp(), {
      conversationId: harness.conversationId,
      createdAtMs: Date.now(),
      key: randomUUID(),
      text: "The deploy finished.",
    });
    await harness.send({ text: "Send it." });
    await harness.runWake();
    await harness.send({ text: "Also send it to Sam." });

    await harness.runUntilIdle();

    const calls = await modelCalls();
    expect(contextBlocks(calls.at(-1))).toEqual([
      turnContextText("<conversation-notes>", "- The deploy finished."),
      expect.not.stringContaining("<conversation-notes>"),
    ]);
  });

  it("shows the notes when the Turn's first step closes an earlier Turn's tool calls", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: [sendTool([])],
      leaseMs: ONE_STEP_LEASE_MS,
    });
    await setModelReplies([sendCallReply(), reply("Checked.")]);
    const first = await harness.send({ text: "Send it." });
    await harness.runWake();
    // The Turn fails with its tool call pending, so the next Turn's step 0
    // closes it, and its step 1 reads the input.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ state: "failed", endedAt: sql`now()` })
      .where(eq(juniorTurns.id, first.turnId));
    await addConversationNote(testApp(), {
      conversationId: harness.conversationId,
      createdAtMs: Date.now(),
      key: randomUUID(),
      text: "The deploy finished.",
    });
    await harness.send({ text: "Did it send?" });

    await harness.runUntilIdle();

    const calls = await modelCalls();
    expect(contextBlocks(calls.at(-1)).at(-1)).toEqual(
      turnContextText("<conversation-notes>", "- The deploy finished."),
    );
  });

  it("asks plugins only what the person typed, not a carried Event", async () => {
    harness = await createTurnHarness(testApp());
    const embedded = mockEmbeddings(() => [1, 0]);
    await setModelReplies([reply("Looking.")]);
    const event = await harness.append({
      text: "Deploy 42 failed.",
      source: createEventSource({
        eventKey: "deploy-42",
        eventType: "deploy.failed",
        identifier: "deploys",
        namespace: "test",
      }),
    });
    // A held Event joins the next person's Turn.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurnInbox)
      .set({ heldAt: sql`now()` })
      .where(eq(juniorTurnInbox.id, event.inputId));
    await harness.send({ text: "What broke?" });

    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(userTexts(call).slice(1)).toEqual([
      "Deploy 42 failed.",
      instructionText("What broke?"),
    ]);
    expect(embedded.flat()).toContain("What broke?");
    expect(embedded.flat().join("\n")).not.toContain("Deploy 42 failed.");
  });

  it("acts for the person when a carried Event is newer than the person's input", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
    });
    mockEmbeddings(() => [1, 0]);
    await setModelReplies([reply("Looking.")]);
    const event = await harness.append({
      text: "Deploy 42 failed.",
      actor: { platform: "system", name: "event" },
      source: createEventSource({
        eventKey: "deploy-42",
        eventType: "deploy.failed",
        identifier: "deploys",
        namespace: "test",
      }),
    });
    // A held Event joins the next person's Turn. This one was sent after
    // the person's input, so it is the Turn's newest input.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurnInbox)
      .set({ heldAt: sql`now()`, sentAt: sql`now() + interval '1 minute'` })
      .where(eq(juniorTurnInbox.id, event.inputId));
    await harness.send({ text: "What broke?" });

    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(userTexts(call).slice(1)).toEqual([
      instructionText("What broke?"),
      "Deploy 42 failed.",
    ]);
    // Only a person's Actor gives the session context an `<actor>` block.
    expect(contextBlocks(call)[0]).toContain(
      `<actor>\n- user_id: ${ACTOR.userId}\n</actor>`,
    );
  });

  it("sends a runtime input, such as an answer, as written, and asks what it asks", async () => {
    harness = await createTurnHarness(testApp());
    const embedded = mockEmbeddings(() => [1, 0]);
    await setModelReplies([reply("Deploying.")]);
    const answer =
      '<question-answer tool_use_id="toolu_deploy">\nAnswered by: Ana\n</question-answer>';
    await harness.send({
      text: "ana@example.com answered inbox item: Deploy?",
      runtimeInput: { text: answer, requestText: "Deploy" },
    });

    await harness.runUntilIdle();

    const [call] = await modelCalls();
    expect(userTexts(call).slice(1)).toEqual([answer]);
    expect(embedded.flat()).toContain("Deploy");
    expect(embedded.flat().join("\n")).not.toContain("answered inbox item");
  });

  it("gives the channel id's type and the name for an input saved before ingress kept the other Slack facts", async () => {
    harness = await createTurnHarness(testApp());
    await setModelReplies([reply("Done.")]);
    const { inputId } = await harness.send({ text: "Check the deploy." });
    const [row] = await harness.engineCtx.executor
      .db()
      .select({ payload: juniorTurnInbox.payload })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.id, inputId));
    await harness.engineCtx.executor
      .db()
      .update(juniorTurnInbox)
      .set({
        payload: {
          ...turnInputPayloadSchema.parse(row?.payload),
          slackChannel: { name: "deploys" },
        },
      })
      .where(eq(juniorTurnInbox.id, inputId));
    await harness.runUntilIdle();

    const [context] = contextBlocks((await modelCalls())[0]);
    expect(context).toContain("- slack.conversation.type: public_channel");
    expect(context).toContain("- slack.conversation.name: #deploys");
    expect(context).not.toContain("slack.bot_user_id");
  });
});
