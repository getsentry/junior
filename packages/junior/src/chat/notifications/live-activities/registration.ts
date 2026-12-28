import type { PluginRegistration } from "@sentry/junior-plugin-api";
import {
  pushLiveActivityState,
  startLiveActivities,
  type PushApp,
} from "@/chat/notifications/live-activities/push";
import {
  startReasoningUpdates,
  updateReasoningTask,
} from "@/chat/notifications/live-activities/reasoning-task";

export const LIVE_ACTIVITIES_REGISTRATION_NAME = "live-activities";

export function liveActivitiesRegistration(app: PushApp): PluginRegistration {
  return {
    manifest: {
      name: LIVE_ACTIVITIES_REGISTRATION_NAME,
      displayName: "Live Activities",
      description: "Thread status on Apple Live Activities",
    },
    tasks: {
      startLiveActivities: {
        trigger: "turn_started",
        async run({ tasks, threadId }) {
          const resumed = await pushLiveActivityState(app, threadId);
          await startLiveActivities(app, threadId);
          if (resumed) await startReasoningUpdates(tasks, { threadId });
        },
      },
      updateLiveActivities: {
        trigger: "turn_ended",
        async run(context) {
          await pushLiveActivityState(app, context.threadId);
        },
      },
      updateReasoning: updateReasoningTask(app),
    },
  };
}
