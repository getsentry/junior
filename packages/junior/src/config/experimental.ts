import * as z from "zod";
import { optionCheck } from "@/config/fields";

const EXPERIMENTAL_FEATURES = [
  "code-channels",
  "context-distillation",
  "operator-tools",
  "passive-routing",
  "user-customization",
] as const;

export type ExperimentalFeature = (typeof EXPERIMENTAL_FEATURES)[number];

const EXPERIMENTAL_FEATURE_SET = new Set<string>(EXPERIMENTAL_FEATURES);

function isExperimentalFeature(value: string): value is ExperimentalFeature {
  return EXPERIMENTAL_FEATURE_SET.has(value);
}

export const experimentalSchema = z
  .record(z.string(), z.unknown())
  .transform((features, ctx) => {
    const enabled: Partial<Record<ExperimentalFeature, boolean>> = {};
    for (const [name, value] of Object.entries(features)) {
      if (value === undefined) {
        continue;
      }
      if (typeof value !== "boolean") {
        ctx.addIssue({
          code: "custom",
          ...optionCheck(
            `experimental.${name} must be a boolean when provided`,
          ),
        });
        return z.NEVER;
      }
      if (!isExperimentalFeature(name)) {
        ctx.addIssue({
          code: "custom",
          ...optionCheck(
            `experimental.${name} is not a known experimental feature. Known features: ${EXPERIMENTAL_FEATURES.join(", ")}`,
          ),
        });
        return z.NEVER;
      }
      enabled[name] = value;
    }
    return enabled;
  })
  .default({});
