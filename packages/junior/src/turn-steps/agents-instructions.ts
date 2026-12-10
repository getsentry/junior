// AGENTS.md on core Turns, as main (`chat/agent/repository-context.ts`): a
// step with a sandbox adds one message when the sandbox's AGENTS.md differs
// from the latest copy in the history, and a step with no sandbox keeps it.
// As main, the Turn's prompt gives no removal notice (`prompt.ts:794`); the
// update after each reply does (`chat/agent/index.ts:1151`).
import type { AppContext } from "@/app/context-types";
import { recordAgentsInstructionsUpdated } from "@/conversations/agents-instructions-events";
import { logException } from "@/chat/logging";
import {
  AGENTS_REMOVAL_NOTICE,
  AGENTS_REPLACEMENT_NOTICE,
  findVisibleAgentsInstructions,
  renderAgentsInstructions,
  showsAgentsInstructions,
  type RepositoryInstructions,
} from "@/chat/repository-instructions";
import type { Message, UserMessage } from "@earendil-works/pi-ai";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

// Reading AGENTS.md can resume the sandbox first.
const AGENTS_INSTRUCTIONS_TIMEOUT_MS = 120_000;

type AgentsSandbox = NonNullable<
  ReturnType<typeof findStepToolPlan>
>["sandbox"];

// The text of the message that the step adds, or undefined. `removal` says
// whether the step may say that the shown copy no longer applies.
function changedInstructionsText(
  history: Message[],
  instructions: RepositoryInstructions | undefined,
  removal: boolean,
): string | undefined {
  const visible = findVisibleAgentsInstructions(history);
  const shown = visible?.active === true;
  if (!instructions) {
    return shown && removal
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

// Reads AGENTS.md and gives the text of the message that the step adds, or
// undefined. A change writes the dashboard's transcript marker.
async function readChangedInstructions(
  app: Pick<AppContext, "stores">,
  turn: { conversationId: string; turnId: string },
  sandbox: AgentsSandbox | undefined,
  history: Message[],
  removal: boolean,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!sandbox?.sandboxRef()) return undefined;
  const instructions = await sandbox.captureRepositoryInstructions(signal);
  const text = changedInstructionsText(history, instructions, removal);
  if (text) {
    // As main, the marker is best effort.
    await recordAgentsInstructionsUpdated(app, {
      conversationId: turn.conversationId,
      instructions,
      turnId: turn.turnId,
    }).catch((error: unknown) =>
      logException(error, "agent.agents_instructions_event.append.failed"),
    );
  }
  return text;
}

/**
 * The AGENTS.md message after a model reply or tool batch, as main's update
 * after each model call.
 */
export async function agentsInstructionsAfterReply(
  app: Pick<AppContext, "stores">,
  turn: { conversationId: string; turnId: string },
  sandbox: AgentsSandbox,
  messages: Message[],
): Promise<UserMessage[]> {
  const text = await readChangedInstructions(
    app,
    turn,
    sandbox,
    messages,
    true,
  );
  return text
    ? [
        {
          role: "user",
          content: [{ type: "text", text }],
          timestamp: Date.now(),
        },
      ]
    : [];
}

/** The AGENTS.md fragment, after the Turn context. */
export function agentsInstructionsFragment(
  app: StepToolPlans & Pick<AppContext, "stores">,
) {
  return fragment("agents-instructions", {
    loader: loader(
      "agents-instructions",
      // A history that ends with tool results had no update after the batch,
      // as after a deadline. Main's resumed run then updates in full
      // (`chat/agent/index.ts:1452`).
      async ({ turn, history }, signal) =>
        await readChangedInstructions(
          app,
          turn,
          findStepToolPlan(app, turn)?.sandbox,
          history,
          history.at(-1)?.role === "toolResult",
          signal,
        ),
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
