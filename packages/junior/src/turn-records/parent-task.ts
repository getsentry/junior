import { renderParentAgentTask } from "@/chat/input-tags";
import type { AgentType } from "@/records/agent-type";
import { agentTypeInstructions } from "@/threads/agent-types";
import { parentMessageAuthorId } from "@/threads/parent-message-author";

export const FORK_INSTRUCTIONS =
  "You are a fork of your parent agent. The messages before your first parent task are copied from the parent's conversation so you have its context. They are not your job: your job is the parent task below. Sandbox files, approvals, and credentials of the parent were not copied, and your sandbox is separate. Verify files in your own sandbox before you use them.";

export function parentTaskText(args: {
  agentType?: AgentType | undefined;
  fork?: true | undefined;
  text: string;
}): string {
  const instructions = [
    args.fork ? FORK_INSTRUCTIONS : undefined,
    agentTypeInstructions(args.agentType),
  ].filter((text) => text !== undefined);
  return renderParentAgentTask([
    ...instructions.flatMap((text) => [text, ""]),
    args.text,
  ]);
}

export function parentMessageAuthor(parentThreadId: string) {
  return {
    fullName: "Parent agent",
    isBot: true,
    userId: parentMessageAuthorId(parentThreadId),
  } as const;
}
