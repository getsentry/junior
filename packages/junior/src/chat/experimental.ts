import type { ExperimentalFeature } from "@/config/experimental";
import type { BaseContext } from "@/base-context";

export type ExperimentalFeaturesConfig = Readonly<
  Partial<Record<ExperimentalFeature, boolean>>
>;

export function isExperimentalFeatureEnabled(
  app: Pick<BaseContext, "config">,
  feature: ExperimentalFeature,
): boolean {
  return app.config.experimental[feature] === true;
}
