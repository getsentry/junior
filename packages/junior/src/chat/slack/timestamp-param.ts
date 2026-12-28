import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack-format/timestamp";
import * as z from "zod";

type SlackTimestampParamResult =
  | { ok: true; value: SlackMessageTs | undefined }
  | { ok: false; error: string };

type RequiredSlackTimestampParamResult =
  | { ok: true; value: SlackMessageTs }
  | { ok: false; error: string };

export function slackTimestampParam(description: string) {
  return z
    .preprocess(
      (value) =>
        typeof value === "number" && Number.isFinite(value)
          ? String(value)
          : value,
      z.string().min(1),
    )
    .describe(description);
}

export function parseSlackTimestampParam(
  field: string,
  value: string | number | undefined,
): SlackTimestampParamResult {
  if (!value) {
    return { ok: true, value: undefined };
  }

  const timestamp = parseSlackMessageTs(String(value));
  if (timestamp) {
    return { ok: true, value: timestamp };
  }

  return {
    ok: false,
    error: `Invalid \`${field}\` Slack timestamp. Use a numeric Slack ts like \`1712345678.123456\`.`,
  };
}

export function parseRequiredSlackTimestampParam(
  field: string,
  value: string | number,
): RequiredSlackTimestampParamResult {
  const timestamp = parseSlackMessageTs(String(value));
  if (timestamp) {
    return { ok: true, value: timestamp };
  }

  return {
    ok: false,
    error: `Invalid \`${field}\` Slack timestamp. Use a numeric Slack ts like \`1712345678.123456\`.`,
  };
}
