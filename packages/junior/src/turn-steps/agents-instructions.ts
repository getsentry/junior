import type { ThreadsContext } from "@/threads/context";
import { recordAgentsInstructionsUpdated } from "@/threads/agents-instructions-events";
import { logException } from "@/chat/logging";
import {
  AGENTS_REMOVAL_NOTICE,
  AGENTS_REPLACEMENT_NOTICE,
  findVisibleAgentsInstructions,
  renderAgentsInstructions,
  showsAgentsInstructions,
} from "@/chat/sandbox/repository-instructions";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import type { Message, UserMessage } from "@earendil-works/pi-ai";
import { fragment, loader, skip } from "@/core/prompt/layout";
import { findStepToolPlan, type StepToolPlans } from "./tool-plan";

const AGENTS_INSTRUCTIONS_TIMEOUT_MS = 120_000;

type AgentsSandbox = NonNullable<
  ReturnType<typeof findStepToolPlan>
>["sandbox"];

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

async function readChangedInstructions(
  app: Pick<ThreadsContext, "stores">,
  turn: { threadId: string; turnId: string },
  sandbox: AgentsSandbox | undefined,
  history: Message[],
  removal: boolean,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!sandbox?.sandboxRef()) return undefined;
  let instructions: RepositoryInstructions | undefined;
  try {
    instructions = await sandbox.captureRepositoryInstructions(signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    logException(error, "agent.agents_instructions.read.failed");
    return undefined;
  }
  const text = changedInstructionsText(history, instructions, removal);
  if (text) {
    await recordAgentsInstructionsUpdated(app, {
      threadId: turn.threadId,
      instructions,
      turnId: turn.turnId,
    }).catch((error: unknown) =>
      logException(error, "agent.agents_instructions_event.append.failed"),
    );
  }
  return text;
}

export async function agentsInstructionsAfterReply(
  app: Pick<ThreadsContext, "stores">,
  turn: { threadId: string; turnId: string },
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

export function agentsInstructionsFragment(
  app: StepToolPlans & Pick<ThreadsContext, "stores">,
) {
  return fragment("agents-instructions", {
    loader: loader(
      "agents-instructions",
      async ({ turn, history }, signal) =>
        await readChangedInstructions(
          app,
          turn,
          findStepToolPlan(app, turn)?.sandbox,
          history,
          history.at(-1)?.role === "toolResult",
          signal,
        ),
      { optional: true, timeoutMs: AGENTS_INSTRUCTIONS_TIMEOUT_MS },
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
