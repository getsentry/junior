import { toOptionalTrimmed } from "@/config/optional-string";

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

export function resolveBotName(
  name: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  return resolveName("botName", name, env["JUNIOR_BOT_NAME"], "junior");
}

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

export interface BotNames {
  name: string;
  slackUserName: string;
}
