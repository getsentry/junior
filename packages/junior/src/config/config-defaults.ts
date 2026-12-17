import * as z from "zod";
import { optionCheck } from "@/config/fields";

export const configDefaultsSchema = z
  .unknown()
  .optional()
  .transform((defaults, ctx): Record<string, unknown> => {
    if (defaults === undefined) {
      return {};
    }
    if (
      typeof defaults !== "object" ||
      defaults === null ||
      Array.isArray(defaults)
    ) {
      ctx.addIssue({
        code: "custom",
        ...optionCheck(
          "configDefaults must be an object keyed by plugin config key",
        ),
      });
      return z.NEVER;
    }
    return structuredClone(Object.fromEntries(Object.entries(defaults)));
  });
