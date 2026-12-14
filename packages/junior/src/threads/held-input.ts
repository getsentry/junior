import type { AppContext } from "@/app/context-types";
import { instructionForInputs } from "@/chat/agent/prompt";
import type {
  AgentInstruction,
  RuntimeInstructionInput,
} from "@/chat/agent/types";
import { loadThreadContextCursor } from "@/threads/thread-context";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import { compat__keptAsNote } from "@/turn-steps/compat__held-input";

export const STOPPED_CONVERSATION_SKIP_REASON = "stopped conversation";

export function isHeldInputMessage(message: ThreadMessage): boolean {
  return message.meta?.skippedReason === STOPPED_CONVERSATION_SKIP_REASON;
}

export async function withHeldInput(
  app: Pick<AppContext, "stores">,
  args: {
    conversation: ThreadState;
    conversationId: string;
    turnId: string;
  },
  instruction: Pick<AgentInstruction, "inputs" | "text">,
): Promise<Pick<AgentInstruction, "inputs" | "text">> {
  const held = args.conversation.messages.filter(
    (message) => isHeldInputMessage(message) && !compat__keptAsNote(message),
  );
  if (held.length === 0) return instruction;
  const afterSeq = await loadThreadContextCursor(app, args);
  const inputs = held
    .filter(
      (message) =>
        afterSeq === undefined ||
        message.seq === undefined ||
        message.seq > afterSeq,
    )
    .map((message): RuntimeInstructionInput => ({
      kind: "runtime",
      text: message.text,
    }));
  if (inputs.length === 0) return instruction;
  return instructionForInputs([
    ...inputs,
    ...(instruction.inputs ?? [
      { kind: "person" as const, text: instruction.text },
    ]),
  ]);
}
