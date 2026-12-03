import type { ExperimentalFeature } from "@/config/experimental";
import type { AppContext } from "@/app/context-types";

/** App-level opt-ins for unstable product features. */
export type ExperimentalFeaturesConfig = Readonly<
  Partial<Record<ExperimentalFeature, boolean>>
>;

/** Return whether one experimental feature is enabled via createApp({ experimental }). */
export function isExperimentalFeatureEnabled(
  app: Pick<AppContext, "config">,
  feature: ExperimentalFeature,
): boolean {
  return app.config.experimental[feature] === true;
}
