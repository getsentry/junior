// An Automation run's Turn on the core Turn engine, from its dispatch to the
// end of its Turn. Only the model and the reply's Delivery are fakes.
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import { enqueueAgentDispatch } from "@/chat/agent-dispatch/work";
import { setModelReplies } from "../fixtures/ai-emulator";
import { createAgentDispatchTestRecord } from "../fixtures/agent-dispatch";
import { patchConfig } from "../fixtures/config";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { createAssistantMessage } from "../fixtures/model-stream";
import { createTurnHarness } from "../fixtures/turn-harness";

describe("an Automation run's dispatch Turn on core", () => {
  it("does not post its final text", async () => {
    const harness = await createTurnHarness();
    onTestFinished(() => harness.close());
    patchConfig({ turnEngine: "core" });
    await setModelReplies([
      createAssistantMessage({ type: "text", text: "Digest posted." }),
    ]);
    const dispatch = await createAgentDispatchTestRecord(randomUUID());

    await harness.withAppQueue(() =>
      enqueueAgentDispatch(dispatch, {
        queue: createConversationWorkQueueTestAdapter(),
      }),
    );
    await harness.runUntilIdle();

    expect(harness.sends()).toEqual([]);
  });
});
