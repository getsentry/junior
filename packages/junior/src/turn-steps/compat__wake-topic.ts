import { TURN_WAKE_TOPIC } from "@/core/turn/topic";

export function compat__wakeTopic(threadWorkTopic: string | undefined): string {
  const named = threadWorkTopic?.trim();
  return named ? `${named}_turn_wake` : TURN_WAKE_TOPIC;
}
