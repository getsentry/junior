import * as z from "zod";

export const slackMessageTsSchema = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d+)?$/)
  .brand<"SlackMessageTs">();

export type SlackMessageTs = z.output<typeof slackMessageTsSchema>;

export function parseSlackMessageTs(
  value: unknown,
): SlackMessageTs | undefined {
  const parsed = slackMessageTsSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function slackMessageTsFromMs(ms: number): SlackMessageTs {
  return slackMessageTsSchema.parse((ms / 1000).toFixed(6));
}
