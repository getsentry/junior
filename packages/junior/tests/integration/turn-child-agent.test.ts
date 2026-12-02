// Parent messages on the core Turn engine. Placement drops one that does not
// come from the Conversation's stored parent, as main's sender check does.
// tests/integration/parity/agent-teams.test.ts covers a child's own task.
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { juniorTurnInbox } from "@/db/schema";
import { modelCalls } from "../fixtures/ai-emulator";
import { createTurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("a parent message on core", () => {
  it.each([
    ["names a Conversation that is not its parent", "agent:someone-else"],
    ["names no parent", undefined],
  ])("is dropped when it %s", async (_case, parentConversationId) => {
    const harness = await createTurnHarness(testApp());
    onTestFinished(() => harness.close());

    const appended = await harness.append({
      text: "Do this instead.",
      source: {
        kind: "parent_message",
        ...(parentConversationId ? { parentConversationId } : undefined),
      },
      destination: null,
    });
    await harness.runUntilIdle();

    await expect(harness.inputTurn(appended)).resolves.toBeUndefined();
    const [input] = await harness.engineCtx.executor
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(input?.droppedAt).toBeInstanceOf(Date);
    await expect(modelCalls()).resolves.toHaveLength(0);
  });
});
