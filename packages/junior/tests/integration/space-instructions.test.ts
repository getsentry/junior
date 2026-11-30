import { afterEach, describe, expect, it } from "vitest";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace } from "@/chat/spaces/store";
import { createAgent } from "../fixtures/agent";
import {
  closeConversationFixture,
  webTestActor,
} from "../fixtures/conversation";
import { signedInViewer } from "../fixtures/user";

const INSTRUCTIONS = "Target the release/2.0 branch in every pull request.";

function modelInputText(agent: { snapshot(): { messages: unknown[] } }) {
  return JSON.stringify(agent.snapshot().messages);
}

describe("Space instructions", () => {
  afterEach(async () => {
    await closeConversationFixture();
  });

  it("reach a Conversation in the Space on its first Turn only", async () => {
    const space = await createSpace({
      creator: await signedInViewer(webTestActor.email),
      instructions: INSTRUCTIONS,
      name: "Billing",
      visibility: "public",
    });
    const root = await getSpaceRoot(space.id);
    const agent = await createAgent({ conversationId: root.conversationId });

    await agent.run("Fix the retry bug.");
    expect(modelInputText(agent)).toContain(INSTRUCTIONS);

    await agent.run("Also add a test.");
    // Only the first Turn's context in history has them.
    expect(modelInputText(agent).split(INSTRUCTIONS)).toHaveLength(2);
  });
});
