import type { Platform } from "@sentry/junior-plugin-api";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { Location } from "@/records/location";

export function turnPromptPlatform(
  location: Location | undefined,
  mode: PromptMode,
): Platform {
  if (mode === "child_agent") return "local";
  return location?.provider === "slack" ? "slack" : "local";
}
