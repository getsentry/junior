import type { JsonObject } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MISSING_ANSWER_REMINDER, readTurnAnswer } from "@/chat/turn-answer";
import { juniorThreads } from "@/db/schema";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { createTurnTools } from "@/turn-steps/tools";
import type { TestToolsBuilder } from "../fixtures/turn-engine";
import {
  modelCalls,
  setModelReplies,
  type ModelCall,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { defineJuniorPlugins } from "@/app";
import { useAppContext } from "../fixtures/app-context";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { useLogRecords } from "../fixtures/logging";
import { createTestApp } from "../fixtures/test-app";
import { ticket, ticketsPlugin } from "../fixtures/tickets-plugin";

const testApp = useAppContext();
const records = useLogRecords();

function eventNames(): string[] {
  return records
    .map((record) => record.eventName)
    .filter((name) => name.startsWith("agent.turn.answer."));
}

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

function userTexts(request: ModelCall | undefined): string[] {
  return (request?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.parts.map((part) => part.text ?? "").join(""));
}

describe("main's answer tools on core Turns", () => {
  it("ends a gated Automation run with its reply", async () => {
    await automationHarness();
    await setModelReplies([call("reply", { text: "All green." })]);
    const { turnId } = await harness.send({
      text: "Post the deploy digest.",
      ...AUTOMATION_RUN,
    });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(readTurnAnswer(await harness.history())).toEqual({
      reply: { text: "All green.", toolCallId: "reply" },
    });
    expect(await modelCalls()).toHaveLength(1);
  });

  it("reminds a gated run once when it stops with text, and it answers", async () => {
    await automationHarness();
    await setModelReplies([text("All green."), call("noReply")]);
    const { turnId } = await harness.send({
      text: "Post the deploy digest.",
      ...AUTOMATION_RUN,
    });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const requests = await modelCalls();
    expect(requests).toHaveLength(2);
    expect(userTexts(requests[1]).at(-1)).toBe(MISSING_ANSWER_REMINDER);
    expect(readTurnAnswer(await harness.history())).toEqual({ noReply: {} });
    expect(eventNames()).toEqual(["agent.turn.answer.reminded"]);
  });

  it("completes a gated run with no answer when it stops with text after the reminder", async () => {
    await automationHarness();
    await setModelReplies([text("All green."), text("Still green.")]);
    const { turnId } = await harness.send({
      text: "Post the deploy digest.",
      ...AUTOMATION_RUN,
    });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(await modelCalls()).toHaveLength(2);
    expect(eventNames()).toEqual([
      "agent.turn.answer.reminded",
      "agent.turn.answer.missing",
    ]);
    const history = await harness.history();
    expect(readTurnAnswer(history)).toBeUndefined();
    expect(
      history.filter(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message).includes(MISSING_ANSWER_REMINDER),
      ),
    ).toHaveLength(1);
  });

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

  it("runs a gated run's answer call past the tool-call limit, and wraps up its other calls", async () => {
    const app = testApp();
    await automationHarness(
      createTurnTools(
        {
          executor: testApp().sql,
          app,
          compat__mainWorkQueue: createVercelThreadWorkQueue(app),
        },
        { ...app.config.bot, maxToolCallsPerTurn: 0 },
      ),
    );
    await setModelReplies([
      call("systemTime", { timezone: "UTC" }),
      call("reply", { text: "Done for now." }),
    ]);
    const { turnId } = await harness.send({
      text: "Post the deploy digest.",
      ...AUTOMATION_RUN,
    });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const results = (await harness.history()).filter(
      (message) => message.role === "toolResult",
    );
    expect(results).toMatchObject([
      { toolName: "systemTime", isError: true },
      { toolName: "reply", isError: false },
    ]);
    expect(JSON.stringify(results[0]?.content)).toContain(
      "Call `reply` now with what you finished",
    );
  });

  it("ends a gated run with no answer at its second failed answer call past the limit", async () => {
    const app = testApp();
    await automationHarness(
      createTurnTools(
        {
          executor: testApp().sql,
          app,
          compat__mainWorkQueue: createVercelThreadWorkQueue(app),
        },
        { ...app.config.bot, maxToolCallsPerTurn: 0 },
      ),
    );
    await setModelReplies([
      call("reply", { text: "" }, "reply-1"),
      call("reply", { text: "" }, "reply-2"),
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
    expect(eventNames()).toEqual(["agent.turn.answer.missing"]);
    const history = await harness.history();
    expect(readTurnAnswer(history)).toBeUndefined();
    expect(history.at(-1)).toMatchObject({
      role: "toolResult",
      toolCallId: "reply-2",
      isError: true,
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

  it("ends a person's Turn quietly with `noReply`", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
    });
    await setModelReplies([call("noReply")]);
    const { turnId } = await harness.send({ text: "Thanks!" });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(await modelCalls()).toHaveLength(1);
    expect((await harness.history()).at(-1)).toMatchObject({
      role: "toolResult",
      toolName: "noReply",
      isError: false,
    });
  });

  it("refuses the first `noReply` after the Turn creates an object", async () => {
    mockGuardianModel(["allow"]);
    const { context: app } = await createTestApp({
      plugins: defineJuniorPlugins([ticketsPlugin]),
    });
    harness = await createTurnHarness(app, { tools: hostTurnTools(app) });
    await setModelReplies([
      call("tickets_file"),
      call("noReply", {}, "noReply-1"),
      call("noReply", {}, "noReply-2"),
    ]);
    const { turnId } = await harness.send({ text: "File the ticket." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const results = (await harness.history()).filter(
      (message) => message.role === "toolResult",
    );
    expect(results).toMatchObject([
      { toolName: "tickets_file", isError: false },
      { toolCallId: "noReply-1", isError: true },
      { toolCallId: "noReply-2", isError: false },
    ]);
    expect(JSON.stringify(results[1]?.content)).toContain(
      `This Turn created [${ticket.title}](${ticket.url}).`,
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
