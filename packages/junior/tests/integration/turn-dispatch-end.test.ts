// A dispatch's record at the end of its Turn on the core Turn engine. Only
// the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import type { JsonObject } from "@earendil-works/pi-ai";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  getDispatchConversationId,
  getDispatchInputMessageId,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import { enqueueAgentDispatch } from "@/chat/agent-dispatch/work";
import { findInputTurn } from "@/core/turn/inbox";
import { settleDispatchTurn } from "@/turn-steps/dispatch-end";
import { modelRejected, setModelReplies } from "../fixtures/ai-emulator";
import { createAgentDispatchTestRecord } from "../fixtures/agent-dispatch";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness, hostTurnTools } from "../fixtures/turn-harness";

function call(name: string, args: JsonObject = {}) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id: name }],
  });
}

function text(value: string) {
  return createAssistantMessage({ type: "text", text: value });
}

// Runs a dispatch's Turn on core and returns the dispatch, with the harness.
async function runDispatch(
  source?: Parameters<typeof createAgentDispatchTestRecord>[2],
) {
  const harness = await createTurnHarness({ tools: hostTurnTools() });
  onTestFinished(() => harness.close());
  patchConfig({ turnEngine: "core" });
  const dispatch = await createAgentDispatchTestRecord(
    randomUUID(),
    undefined,
    source,
  );
  await harness.withAppQueue(() =>
    enqueueAgentDispatch(dispatch, {
      queue: createConversationWorkQueueTestAdapter(),
    }),
  );
  await harness.runUntilIdle();
  return { dispatch, harness };
}

describe("a dispatch's record at its core Turn's end", () => {
  it("completes an Automation run that answers with `reply` or `noReply`", async () => {
    for (const answer of [
      call("reply", { text: "All green." }),
      call("noReply"),
    ]) {
      await setModelReplies([answer]);
      const { dispatch } = await runDispatch();

      await expect(getDispatchRecord(dispatch.id)).resolves.toMatchObject({
        status: "completed",
      });
    }
  });

  it("blocks an Automation run with its `reportBlocked` reason, once", async () => {
    await setModelReplies([
      call("reportBlocked", { missing: "A GitHub account is not connected." }),
    ]);
    const { dispatch, harness } = await runDispatch();
    const settled = await getDispatchRecord(dispatch.id);

    expect(settled).toMatchObject({
      status: "blocked",
      errorMessage: "A GitHub account is not connected.",
    });
    // A redelivered Turn end leaves the settled dispatch as it is.
    const conversationId = getDispatchConversationId(dispatch);
    const turn = await findInputTurn(harness.engineCtx, {
      conversationId,
      idempotencyKey: getDispatchInputMessageId(dispatch.id),
    });
    await settleDispatchTurn(harness.engineCtx, {
      conversationId,
      turnId: turn!.turnId,
    });
    await expect(getDispatchRecord(dispatch.id)).resolves.toEqual(settled);
  });

  it("fails an Automation run that ends without an answer", async () => {
    await setModelReplies([text("Digest posted."), text("Digest posted.")]);
    const { dispatch } = await runDispatch();

    await expect(getDispatchRecord(dispatch.id)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Automation run ended without an answer.",
    });
  });

  it("fails a dispatch whose Turn fails", async () => {
    await setModelReplies([modelRejected()]);
    const { dispatch } = await runDispatch();

    await expect(getDispatchRecord(dispatch.id)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Agent turn failed",
    });
  });

  it("completes a plugin dispatch with its sent reply as the result message", async () => {
    await setModelReplies([text("Triaged.")]);
    const { dispatch, harness } = await runDispatch({
      kind: "plugin_dispatch",
    });

    expect(harness.sends().map((send) => send.text)).toEqual(["Triaged."]);
    await expect(getDispatchRecord(dispatch.id)).resolves.toMatchObject({
      status: "completed",
      resultMessageTs: "message-1",
    });
  });
});
