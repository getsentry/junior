import { renderDataTag } from "@/chat/input-tags";

const AGENT_UPDATE_TEXT_MAX_LENGTH = 12_000;

export type AgentUpdateStatus =
  | "blocked"
  | "done"
  | "failed"
  | "stopped"
  | "waiting";

export interface AgentUpdate {
  status: AgentUpdateStatus;
  text: string;
}

type AgentUpdateSource = "child_agent" | "watch";

export function renderAgentResult(args: {
  conversationId: string;
  name?: string | undefined;
  source: AgentUpdateSource;
  title?: string | undefined;
  update: AgentUpdate;
  use?: string | undefined;
  waitingOn?: string | undefined;
}): string {
  const text = args.update.text.trim().slice(0, AGENT_UPDATE_TEXT_MAX_LENGTH);
  return renderDataTag(
    "agent-result",
    {
      conversation_id: args.conversationId,
      name: args.name,
      source: args.source,
      status: args.update.status,
      title: args.title,
      waiting_on: args.waitingOn,
    },
    "An agent",
    text || "(empty)",
    args.use,
  );
}
