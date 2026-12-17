import type { ExperimentalFeature } from "@/config/experimental";
import type { AppContext } from "@/app/context-types";

export type ExperimentalFeaturesConfig = Readonly<
  Partial<Record<ExperimentalFeature, boolean>>
>;

export function isExperimentalFeatureEnabled(
  app: Pick<AppContext, "config">,
  feature: ExperimentalFeature,
): boolean {
  return app.config.experimental[feature] === true;
}
