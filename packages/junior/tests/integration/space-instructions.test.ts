import { describe, expect, it } from "vitest";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace, updateSpace } from "@/chat/spaces/store";
import { createAgent } from "../fixtures/agent";
import { webTestActor } from "../fixtures/conversation";
import { signedInViewer } from "../fixtures/user";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const INSTRUCTIONS = "Target the release/2.0 branch in every pull request.";
const CHANGED = "Target the release/3.0 branch in every pull request.";

function modelInputText(agent: { snapshot(): { messages: unknown[] } }) {
  return JSON.stringify(agent.snapshot().messages);
}

describe("Space instructions", () => {
  it("reach a Conversation in the Space on its first Turn and after each edit", async () => {
    const space = await createSpace(testApp(), {
      creator: await signedInViewer(testApp(), webTestActor.email),
      instructions: INSTRUCTIONS,
      name: "Billing",
      visibility: "public",
    });
    const root = await getSpaceRoot(testApp(), space.id);
    const agent = await createAgent(testApp(), {
      conversationId: root.conversationId,
    });

    await agent.run("Fix the retry bug.");
    expect(modelInputText(agent)).toContain(INSTRUCTIONS);

    await agent.run("Also add a test.");
    // Only the first Turn's context in history has them.
    expect(modelInputText(agent).split(INSTRUCTIONS)).toHaveLength(2);

    await updateSpace(testApp(), space.id, { instructions: CHANGED });
    await agent.run("Now open the pull request.");
    expect(modelInputText(agent)).toContain(
      "Space members changed the instructions for this Space.",
    );
    expect(modelInputText(agent).split(CHANGED)).toHaveLength(2);

    await updateSpace(testApp(), space.id, { instructions: null });
    await agent.run("Thanks.");
    expect(modelInputText(agent)).toContain(
      "This Conversation no longer has Space instructions.",
    );
  });
});
