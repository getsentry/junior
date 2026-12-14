import { createHash } from "node:crypto";

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(",")}]`;
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      (a, b) => a[0].localeCompare(b[0]),
    );
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`).join(",")}}`;
  }

  const serialized = JSON.stringify(value);
  return serialized === undefined ? String(value) : serialized;
}

/**
 * Keys a side-effect tool call by its tool and input, in any key order. The
 * input is hashed so the key fits in a Postgres index entry however large the
 * input is, such as a long canvas body.
 */
export function createOperationKey(
  toolName: string,
  input: Record<string, unknown>,
): string {
  const digest = createHash("sha256")
    .update(stableSerialize(input))
    .digest("hex");
  return `${toolName}:${digest}`;
}
