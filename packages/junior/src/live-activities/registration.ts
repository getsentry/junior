import type { PluginRegistration } from "@sentry/junior-plugin-api";
import {
  pushLiveActivityState,
  startLiveActivities,
  type PushApp,
} from "./push";
import { updateReasoningTask } from "./reasoning-task";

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
        async run(context) {
          await startLiveActivities(app, context.threadId);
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
