// Core keeps the Source of each Turn input opaque. The host wrote a
// plugin-api Source there, and reads it back through here.
import { sourceSchema, type Source } from "@sentry/junior-plugin-api";
import type { TurnSource } from "@/db/schema/turn-inbox";

/** Reads back the Source that the host stored on a Turn input. */
export function inputSource(source: TurnSource): Source {
  return sourceSchema.parse(source);
}
