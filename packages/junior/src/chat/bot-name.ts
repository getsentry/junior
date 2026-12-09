import { toOptionalTrimmed } from "@/chat/optional-string";

function resolveName(
  option: "botName" | "botSlackName",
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
 * Resolve the name Junior goes by: `name`, then `JUNIOR_BOT_NAME`,
 * then `junior`. A build passes `juniorNitro({ botName })` as `name`.
 */
export function resolveBotName(
  name: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  return resolveName("botName", name, env["JUNIOR_BOT_NAME"], "junior");
}

/**
 * Resolve Junior's Slack bot username: `name`, then `JUNIOR_BOT_SLACK_NAME`,
 * then `botName`. A build passes `juniorNitro({ botSlackName })` as `name`.
 */
export function resolveBotSlackName(
  name: string | undefined,
  env: NodeJS.ProcessEnv,
  botName: string,
): string {
  return resolveName(
    "botSlackName",
    name,
    env["JUNIOR_BOT_SLACK_NAME"],
    botName,
  );
}

/** The names that the system prompt gives the bot. */
export interface BotNames {
  /** The name the bot goes by. */
  name: string;
  /** The bot's Slack username. */
  slackUserName: string;
}
