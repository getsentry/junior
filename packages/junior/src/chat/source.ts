import { sourceSchema, type Source } from "@sentry/junior-plugin-api";

/*
 * TODO(dcramer): Delete SessionSource and this module after resume and SQL
 * Location reads no longer use Conversation.sessionSource.
 */
export type SessionSource =
  | Extract<Source, { kind: "web" }>
  | Extract<Source, { kind: "local" }>
  | Omit<Extract<Source, { kind: "slack" }>, "messageTs">;

export function normalizeSessionSource(
  value: Source | undefined,
): SessionSource | undefined {
  if (!value) {
    return undefined;
  }
  if (value.kind === "local") {
    return {
      kind: "local",
      visibility: value.visibility,
      conversationId: value.conversationId,
    };
  }
  if (value.kind === "web") {
    return {
      kind: "web",
      visibility: value.visibility,
      conversationId: value.conversationId,
    };
  }
  if (
    value.kind === "event" ||
    value.kind === "scheduled_automation" ||
    value.kind === "event_automation" ||
    value.kind === "plugin_dispatch" ||
    value.kind === "parent_message"
  ) {
    return undefined;
  }
  const threadTs = value.threadTs?.trim();
  return {
    kind: "slack",
    visibility: value.visibility,
    teamId: value.teamId,
    channelId: value.channelId,
    ...(threadTs ? { threadTs } : undefined),
  };
}

export function parseSessionSource(value: unknown): SessionSource | undefined {
  const parsed = sourceSchema.safeParse(value);
  return parsed.success ? normalizeSessionSource(parsed.data) : undefined;
}
