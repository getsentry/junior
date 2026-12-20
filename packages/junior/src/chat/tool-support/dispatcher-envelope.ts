import type * as z from "zod";

export function nestedArgumentsErrorMap(label: string): z.core.$ZodErrorMap {
  return (issue) =>
    issue.code === "unrecognized_keys"
      ? `${label} arguments must be nested under arguments, not top-level fields: ${issue.keys.join(", ")}`
      : undefined;
}
