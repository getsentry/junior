import { parseSlackUserId, type SlackUserId } from "@/chat/slack-format/ids";
import * as z from "zod";

type RequiredSlackUserIdParamResult =
  | { ok: true; value: SlackUserId }
  | { ok: false; error: string };

export function slackUserIdParam(description: string) {
  return z.string().min(1).describe(description);
}

export function parseRequiredSlackUserIdParam(
  field: string,
  value: unknown,
): RequiredSlackUserIdParamResult {
  const userId = parseSlackUserId(value);
  if (userId) {
    return { ok: true, value: userId };
  }

  return {
    ok: false,
    error: `Invalid \`${field}\` Slack user ID. Use a Slack user ID like \`U123\` or \`W123\`.`,
  };
}
