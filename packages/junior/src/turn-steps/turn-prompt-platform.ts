import type { Platform } from "@sentry/junior-plugin-api";
import { promptPlatform } from "@/chat/agent/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { Location } from "@/threads/location";

export function turnPromptPlatform(
  location: Location | undefined,
  mode: PromptMode,
): Platform {
  if (mode !== "conversation") return promptPlatform({ location }, mode);
  return location?.provider === "slack" ? "slack" : "local";
}
