import { TURN_WAKE_TOPIC } from "@/core/turn/topic";

export function compat__wakeTopic(
  conversationWorkTopic: string | undefined,
): string {
  const named = conversationWorkTopic?.trim();
  return named ? `${named}_turn_wake` : TURN_WAKE_TOPIC;
}
