import { toOptionalTrimmed } from "@/chat/optional-string";

function resolveName(
  option: "botName" | "botDisplayName",
  name: string | undefined,
  envValue: string | undefined,
  fallback: string,
): string {
  if (name !== undefined) {
    const trimmed = toOptionalTrimmed(name);
    if (!trimmed) {
      throw new Error(`${option} must not be empty`);
    }
    return trimmed;
  }
  return toOptionalTrimmed(envValue) ?? fallback;
}

/**
 * Resolve the name Junior uses for itself: `name`, then `JUNIOR_BOT_NAME`,
 * then `junior`. A build passes `juniorNitro({ botName })` as `name`.
 */
export function resolveBotName(
  name: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  return resolveName("botName", name, env["JUNIOR_BOT_NAME"], "junior");
}

/**
 * Resolve the name that web pages show for Junior: `name`, then
 * `JUNIOR_BOT_DISPLAY_NAME`, then `botName`. A build passes
 * `juniorNitro({ botDisplayName })` as `name`.
 */
export function resolveBotDisplayName(
  name: string | undefined,
  env: NodeJS.ProcessEnv,
  botName: string,
): string {
  return resolveName(
    "botDisplayName",
    name,
    env["JUNIOR_BOT_DISPLAY_NAME"],
    botName,
  );
}
