// AGENTS.md on core Turns, as main (`chat/agent/repository-context.ts`): a
// step with a sandbox adds one message when the sandbox's AGENTS.md differs
// from the latest copy in the history, and a step with no sandbox keeps it.
// As main, only a step after a tool batch says that a copy no longer
// applies (`chat/agent/prompt.ts:794`, `chat/agent/index.ts:1151`).
import type { AppContext } from "@/app/context-types";
import { recordAgentsInstructionsUpdated } from "@/chat/conversations/agents-instructions-events";
import { logException } from "@/chat/logging";
import {
  AGENTS_REMOVAL_NOTICE,
  AGENTS_REPLACEMENT_NOTICE,
  findVisibleAgentsInstructions,
  renderAgentsInstructions,
  showsAgentsInstructions,
  type RepositoryInstructions,
} from "@/chat/repository-instructions";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

// Reading AGENTS.md can resume the sandbox first.
const AGENTS_INSTRUCTIONS_TIMEOUT_MS = 120_000;

// The text of the message that the step adds, or undefined.
function changedInstructionsText(
  { history }: PromptBuildContext,
  instructions: RepositoryInstructions | undefined,
): string | undefined {
  const visible = findVisibleAgentsInstructions(history);
  const shown = visible?.active === true;
  if (!instructions) {
    const afterBatch = history.at(-1)?.role === "toolResult";
    return shown && afterBatch
      ? renderAgentsInstructions({ text: AGENTS_REMOVAL_NOTICE })
      : undefined;
  }
  if (showsAgentsInstructions(visible, instructions)) return undefined;
  return renderAgentsInstructions({
    directory: instructions.directory,
    text: shown
      ? `${AGENTS_REPLACEMENT_NOTICE}\n\n${instructions.text}`
      : instructions.text,
  });
}

/** The AGENTS.md fragment, after the Turn context. */
export function agentsInstructionsFragment(
  app: StepToolPlans & Pick<AppContext, "stores">,
) {
  return fragment("agents-instructions", {
    loader: loader(
      "agents-instructions",
      async (ctx) => {
        const sandbox = findStepToolPlan(app, ctx.turn)?.sandbox;
        if (!sandbox?.sandboxRef()) return undefined;
        const instructions = await sandbox.captureRepositoryInstructions();
        const text = changedInstructionsText(ctx, instructions);
        if (text) {
          // As main, the dashboard's transcript marker is best effort.
          await recordAgentsInstructionsUpdated(app, {
            conversationId: ctx.turn.conversationId,
            instructions,
            turnId: ctx.turn.turnId,
          }).catch((error: unknown) =>
            logException(
              error,
              "agent.agents_instructions_event.append.failed",
            ),
          );
        }
        return text;
      },
      { timeoutMs: AGENTS_INSTRUCTIONS_TIMEOUT_MS },
    ),
    format: (text) =>
      text
        ? {
            role: "user" as const,
            content: [{ type: "text" as const, text }],
          }
        : skip("AGENTS.md is unchanged"),
  });
}
