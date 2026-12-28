const LEGACY_RESULT_EVENT_TYPE_PREFIX = "agent_invocation.";

export function isLegacyResultEventType(eventType: string): boolean {
  return eventType.startsWith(LEGACY_RESULT_EVENT_TYPE_PREFIX);
}

export const AGENT_UPDATE_EVENT_TYPE = "agent.update";

const LEGACY_AGENT_REPLY_EVENT_TYPE = "agent.reply";

export function isAgentUpdateEventType(eventType: string): boolean {
  return (
    eventType === AGENT_UPDATE_EVENT_TYPE ||
    eventType === LEGACY_AGENT_REPLY_EVENT_TYPE
  );
}

export const AGENT_MESSAGE_EVENT_TYPE = "agent.message";

export const TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE = "agent.top_level_message";

export function isAgentMessageEventType(eventType: string): boolean {
  return (
    eventType === AGENT_MESSAGE_EVENT_TYPE ||
    eventType === TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE
  );
}
