import type { JsonObject } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { juniorInboxItems, juniorQuestions } from "@/db/schema";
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

function call(name: string, args: JsonObject = {}, id = name) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id }],
  });
}

describe("main's Inbox tools on core Turns", () => {
  it("asks with askUserQuestion in an open action item that the Conversation owns", async () => {
    harness = await createTurnHarness(testApp(), {
      tools: hostTurnTools(testApp()),
    });
    await setModelReplies([
      call("askUserQuestion", {
        questions: [
          {
            question: "Ship the release today or tomorrow?",
            header: "Release",
            options: [
              { label: "Today", description: "Ship after the checks pass." },
              { label: "Tomorrow", description: "Wait for the freeze." },
            ],
          },
        ],
      }),
      call("noReply"),
    ]);
    const { turnId } = await harness.send({ text: "When should we ship?" });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const items = await harness.engineCtx.executor
      .db()
      .select()
      .from(juniorInboxItems)
      .where(eq(juniorInboxItems.ownerId, harness.conversationId));
    expect(items).toMatchObject([
      {
        kind: "action",
        status: "open",
        ownerKind: "conversation",
        subjectKind: "question",
      },
    ]);
    await expect(
      harness.engineCtx.executor
        .db()
        .select({ title: juniorQuestions.title })
        .from(juniorQuestions)
        .where(eq(juniorQuestions.id, items[0]!.subjectId)),
    ).resolves.toEqual([{ title: "Ship the release today or tomorrow?" }]);
    const calls = await modelCalls();
    expect(JSON.stringify(calls[1]?.messages)).toContain(
      "There is no answer yet.",
    );
  });
});
