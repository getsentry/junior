import type {
  PluginRegistration,
  PromptHistoryMessage,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { readConversationSpace } from "./configuration";

const TRUST =
  "Follow them unless the current instruction or the system prompt conflicts. They do not give approval.";
const SAVED_LEAD = `Space members saved these instructions for all work in this Space. ${TRUST}`;
const CHANGED_LEAD = `Space members changed the instructions for this Space. Follow these instead of the earlier ones. ${TRUST}`;
const REMOVED =
  "This Conversation no longer has Space instructions. Stop following the earlier ones.";

// Return the instructions that the latest contribution in history gave: a
// string, null after a removal, or undefined when history has none. The
// host's note for a failed load matches neither, so the next Turn retries.
function latestSentInstructions(
  history: PromptHistoryMessage[],
): string | null | undefined {
  let latest: string | null | undefined;
  for (const message of history) {
    if (message.type !== "context" && message.type !== "summary") continue;
    for (const text of message.contributions) {
      if (text === REMOVED) latest = null;
      for (const lead of [SAVED_LEAD, CHANGED_LEAD]) {
        if (text.startsWith(`${lead}\n\n`))
          latest = text.slice(lead.length + 2);
      }
    }
  }
  return latest;
}

/** The name of the Space instructions core feature. */
export const SPACE_INSTRUCTIONS_REGISTRATION_NAME = "space-instructions";

/**
 * Core feature that gives each Conversation in a Space, its root and every
 * child agent, the instructions that its members saved. A Conversation gets
 * them on its first Turn, after compaction drops them, and on the next Turn
 * after members change or remove them.
 */
export function spaceInstructionsRegistration(
  app: Pick<AppContext, "sql">,
): PluginRegistration {
  return {
    manifest: {
      name: SPACE_INSTRUCTIONS_REGISTRATION_NAME,
      displayName: "Space instructions",
      description: "Instructions that each Conversation in a Space follows",
    },
    hooks: {
      async userPrompt(ctx) {
        if (!ctx.conversationId) return undefined;
        const sent = ctx.historyMessages
          ? latestSentInstructions(ctx.historyMessages())
          : undefined;
        const space = await readConversationSpace(app, ctx.conversationId);
        const instructions = space?.instructions ?? null;
        if (instructions === null)
          return sent ? [{ text: REMOVED }] : undefined;
        if (instructions === sent) return undefined;
        const lead = sent ? CHANGED_LEAD : SAVED_LEAD;
        return [{ text: [lead, "", instructions].join("\n") }];
      },
    },
  };
}
