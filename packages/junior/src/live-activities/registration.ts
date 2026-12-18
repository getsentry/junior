import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { pushLiveActivityState, startLiveActivities } from "./push";

export const LIVE_ACTIVITIES_REGISTRATION_NAME = "live-activities";

export function liveActivitiesRegistration(
  app: Pick<AppContext, "config" | "sql" | "state">,
): PluginRegistration {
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
    },
  };
}
