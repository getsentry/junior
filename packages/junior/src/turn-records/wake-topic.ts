import { TURN_WAKE_TOPIC } from "@/core/turn/topic";

export function turnWakeTopic(threadWorkTopic: string | undefined): string {
  const named = threadWorkTopic?.trim();
  return named ? `${named}_turn_wake` : TURN_WAKE_TOPIC;
}
