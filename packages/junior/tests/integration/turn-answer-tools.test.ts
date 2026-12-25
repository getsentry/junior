import type { JsonObject } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { readTurnAnswer } from "@/chat/turn-answer";
import { juniorThreads } from "@/db/schema";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;

afterEach(() => harness?.close());

const AUTOMATION_RUN = {
  source: { kind: "scheduled_automation" },
  actor: { platform: "system", name: "automation" },
} as const;

async function automationHarness(tools = hostTurnTools(testApp())) {
  harness = await createTurnHarness(testApp(), { tools });
  await harness.engineCtx.executor
    .db()
    .update(juniorThreads)
    .set({ kind: "automation" })
    .where(eq(juniorThreads.threadId, harness.threadId));
  return harness;
}

function call(name: string, args: JsonObject = {}, id = name) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id }],
  });
}

function text(value: string) {
  return createAssistantMessage({ type: "text", text: value });
}

describe("main's answer tools on core Turns", () => {
  it("runs no call of a message that mixes `reply` with another call, and ends at `reply` alone", async () => {
    await automationHarness();
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "reply", arguments: { text: "All green." }, id: "mixed" },
          { name: "systemTime", arguments: { timezone: "UTC" }, id: "time" },
        ],
      }),
      call("reply", { text: "All green." }),
    ]);
    const { turnId } = await harness.send({
      text: "Post the deploy digest.",
      ...AUTOMATION_RUN,
    });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(await modelCalls()).toHaveLength(2);
    const history = await harness.history();
    const results = history.filter((message) => message.role === "toolResult");
    expect(results).toMatchObject([
      { toolCallId: "mixed", isError: true },
      { toolCallId: "time", isError: true },
      { toolCallId: "reply", isError: false },
    ]);
    expect(JSON.stringify(results[1]?.content)).toContain(
      "reply must be the only tool call in its assistant message",
    );
    expect(readTurnAnswer(history)).toEqual({
      reply: { text: "All green.", toolCallId: "reply" },
    });
  });

  it("disables `reply` in a person's Turn on an Automation run", async () => {
    await automationHarness();
    await setModelReplies([call("reply", { text: "Hi." }), text("Hi.")]);
    const { turnId } = await harness.send({ text: "What did the run find?" });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [result] = (await harness.history()).filter(
      (message) => message.role === "toolResult",
    );
    expect(result).toMatchObject({ toolName: "reply", isError: true });
    expect(JSON.stringify(result?.content)).toContain(
      "This Turn cannot send a `reply`.",
    );
  });

  it("fails the step when a text stop continues and no prompt message follows the reply", async () => {
    const host = hostTurnTools(testApp());
    const alwaysContinue: TestToolsBuilder = async (...args) => ({
      ...(await host(...args)),
      onTextStop: () => Promise.resolve("continue"),
    });
    harness = await createTurnHarness(testApp(), {
      tools: alwaysContinue,
    });
    await setModelReplies([text("Done.")]);
    const { turnId } = await harness.send({ text: "Check the deploy." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
  });
});
