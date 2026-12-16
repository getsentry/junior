import { sourceSchema, type Source } from "@sentry/junior-plugin-api";
import type { TurnSource } from "@/db/schema/turn-inbox";

export function inputSource(source: TurnSource): Source {
  return sourceSchema.parse(source);
}
