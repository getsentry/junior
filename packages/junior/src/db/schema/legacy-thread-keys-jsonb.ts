import { customType } from "drizzle-orm/pg-core";
import { readLegacyThreadKeys } from "@/threads/legacy-keys";

export const legacyThreadKeysJsonb = customType<{
  data: unknown;
  driverData: unknown;
}>({
  dataType() {
    return "jsonb";
  },
  toDriver(value) {
    return JSON.stringify(value);
  },
  fromDriver(value) {
    if (typeof value !== "string") return readLegacyThreadKeys(value);
    try {
      const parsed: unknown = JSON.parse(value);
      return readLegacyThreadKeys(parsed);
    } catch {
      return value;
    }
  },
});
