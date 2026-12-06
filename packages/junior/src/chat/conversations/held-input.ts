import type { AppContext } from "@/app/context-types";
import { instructionForInputs } from "@/chat/agent/prompt";
import type {
  AgentInstruction,
  RuntimeInstructionInput,
} from "@/chat/agent/types";
import { loadThreadContextCursor } from "@/chat/conversations/thread-context";
import type {
  ConversationMessage,
  ThreadConversationState,
} from "@/chat/state/conversation";
import { compat__keptAsNote } from "@/turn-steps/compat__held-input";

/**
 * Skip reason on the Message that saves held input: a stopped Conversation's,
 * or one's at the automated-turn limit. Stored rows keep the old name.
 */
export const STOPPED_CONVERSATION_SKIP_REASON = "stopped conversation";

/** Return whether a Message saves input that a stopped Conversation held. */
export function isHeldInputMessage(message: ConversationMessage): boolean {
  return message.meta?.skippedReason === STOPPED_CONVERSATION_SKIP_REASON;
}

/**
 * Put the input that a stopped Conversation held since the previous Turn
 * before the inputs of this Turn, so the Turn gets it as Turn input. The
 * cursor is read only when the Conversation holds input.
 */
export async function withHeldInput(
  app: Pick<AppContext, "stores">,
  args: {
    conversation: ThreadConversationState;
    conversationId: string;
    turnId: string;
  },
  instruction: Pick<AgentInstruction, "inputs" | "text">,
): Promise<Pick<AgentInstruction, "inputs" | "text">> {
  // Core also kept its held input as a note, which the Turn shows.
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
