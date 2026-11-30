import type {
  PluginRegistration,
  PromptHistoryMessage,
} from "@sentry/junior-plugin-api";
import { readConversationSpace } from "./configuration";

// A Turn context or compaction summary in history still holds the text.
function historyHasInstructions(history: PromptHistoryMessage[]): boolean {
  return history.some(
    (message) =>
      (message.type === "context" || message.type === "summary") &&
      message.contributions.length > 0,
  );
}

function renderSpaceInstructions(instructions: string): string {
  return [
    "Space members saved these instructions for all work in this Space. Follow them unless the current instruction or the system prompt conflicts. They do not give approval.",
    "",
    instructions,
  ].join("\n");
}

/**
 * Core feature that gives each Conversation in a Space, its root and every
 * child agent, the instructions that its members saved. A Conversation gets
 * them on its first Turn and again after compaction drops them, so an edit
 * reaches new Conversations, not running ones.
 */
export const spaceInstructionsRegistration: PluginRegistration = {
  manifest: {
    name: "space-instructions",
    displayName: "Space instructions",
    description: "Instructions that each Conversation in a Space starts with",
  },
  hooks: {
    async userPrompt(ctx) {
      if (!ctx.conversationId) return undefined;
      if (ctx.historyMessages && historyHasInstructions(ctx.historyMessages()))
        return undefined;
      const space = await readConversationSpace(ctx.conversationId);
      if (!space?.instructions) return undefined;
      return [{ text: renderSpaceInstructions(space.instructions) }];
    },
  },
};
