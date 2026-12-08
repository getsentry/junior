// Main's `JUNIOR_CONVERSATION_WORK_QUEUE_TOPIC` names a deployment's wake
// topic, such as a Preview's own (chat/task-execution/vercel-queue.ts:34-44).
// Core's wakes take a topic named after it. Main's consumer reads the named
// topic, so core's differs. The build's route table reads this file, so it
// imports no runtime config.
import { TURN_WAKE_TOPIC } from "@/core/turn/topic";

/** Core's wake topic for main's conversation work topic setting. */
export function compat__wakeTopic(
  conversationWorkTopic: string | undefined,
): string {
  const named = conversationWorkTopic?.trim();
  return named ? `${named}_turn_wake` : TURN_WAKE_TOPIC;
}
