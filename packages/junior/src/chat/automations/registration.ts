import type {
  PluginRegistration,
  PromptHistoryMessage,
  UserPromptContext,
  UserPromptContribution,
} from "@sentry/junior-plugin-api";
import { readConversationAutomationRun } from "@/chat/automations/conversation-run";
import { isPersonInput } from "@/chat/conversations/kind-behavior";

function shownInHistory(messages: PromptHistoryMessage[]): boolean {
  return messages.some(
    (message) => "contributions" in message && message.contributions.length > 0,
  );
}

// A person who asks to move an Automation run often means where its later
// runs post, which only the Automation sets. The fact stays in history, so a
// Turn adds it only when history does not show it.
async function automationRunContext(
  ctx: UserPromptContext,
): Promise<UserPromptContribution[] | undefined> {
  if (!ctx.conversationId || !isPersonInput(ctx.source.kind)) return undefined;
  if (shownInHistory(ctx.historyMessages?.() ?? [])) return undefined;
  const run = await readConversationAutomationRun(ctx.conversationId);
  if (!run) return undefined;
  return [
    {
      text: `This conversation is a run of ${run.kind} automation ${run.automationId}. The automation sets where its later runs post: to change that, update the automation. Moving this conversation does not change it.`,
    },
  ];
}

/**
 * Core feature that tells a person's Turn in an Automation run which
 * Automation it is a run of, so the agent changes the Automation when the
 * person means its later runs.
 */
export const automationRunsRegistration: PluginRegistration = {
  manifest: {
    name: "automation-runs",
    displayName: "Automation runs",
    description: "Which Automation a run Conversation belongs to",
  },
  hooks: {
    userPrompt: automationRunContext,
  },
};
