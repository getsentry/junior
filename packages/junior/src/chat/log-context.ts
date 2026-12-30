import { normalizeIdentityEmail } from "@/chat/identity-email";
import * as Sentry from "@/chat/sentry";

export type LogAttributeValue = string | number | boolean | string[];
export type LogAttributes = Record<string, LogAttributeValue>;

export interface LogContext {
  threadId?: string | undefined;
  threadPath?: string[] | undefined;
  platform?: string | undefined;
  requestId?: string | undefined;
  messageThreadId?: string | undefined;
  destinationName?: string | undefined;
  userId?: string | undefined;
  userName?: string | undefined;
  userEmail?: string | undefined;
  userFullName?: string | undefined;
  runId?: string | undefined;
  turnId?: string | undefined;
  turnSourceKind?: string | undefined;
  eventType?: string | undefined;
  actorType?: string;
  actorId?: string;
  taskId?: string;
  credentialAllowedWhen?: string;
  assistantUserName?: string;
  modelId?: string | undefined;
  skillName?: string;
}

function definedAttributes(
  attributes: Record<string, string | undefined>,
): LogAttributes {
  return Object.fromEntries(
    Object.entries(attributes).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

function conversationTree(threadPath: string[]): string {
  return threadPath
    .map((id) => id.replaceAll("%", "%25").replaceAll("~", "%7E"))
    .join("~");
}

export function logContextToAttributes(context: LogContext): LogAttributes {
  return definedAttributes({
    "gen_ai.conversation.id": context.threadId,
    "gen_ai.conversation.tree":
      context.threadPath && conversationTree(context.threadPath),
    "app.conversation.root_id": context.threadPath?.[0],
    "app.platform": context.platform,
    "app.request.id": context.requestId,
    "messaging.system":
      context.platform === "slack" ? "slack" : context.platform,
    "messaging.message.conversation_id": context.messageThreadId,
    "messaging.destination.name": context.destinationName,
    "user.id": context.userId,
    "user.name": context.userName,
    "user.email": normalizeIdentityEmail(context.userEmail),
    "user.full_name": context.userFullName,
    "app.run.id": context.runId,
    "app.turn.id": context.turnId,
    "app.turn.source_kind": context.turnSourceKind,
    "app.event.event_type": context.eventType,
    "app.actor.type": context.actorType,
    "app.actor.id": context.actorId,
    "app.task.id": context.taskId,
    "app.credential.allowed_when": context.credentialAllowedWhen,
    "gen_ai.agent.name": context.assistantUserName,
    "gen_ai.request.model": context.modelId,
    "app.skill.name": context.skillName,
  });
}

export function runWithLogAttributes<T>(
  attributes: LogAttributes,
  callback: () => T,
): T {
  return Sentry.withScope((scope) => {
    scope.setAttributes(attributes);
    return callback();
  });
}

function isLogAttributeValue(value: unknown): value is LogAttributeValue {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    (Array.isArray(value) && value.every((entry) => typeof entry === "string"))
  );
}

function toLogAttributes(values: unknown): LogAttributes {
  if (typeof values !== "object" || values === null) return {};
  return Object.fromEntries(
    Object.entries(values).filter(
      (entry): entry is [string, LogAttributeValue] =>
        isLogAttributeValue(entry[1]),
    ),
  );
}

export function getBoundLogAttributes(): LogAttributes {
  return toLogAttributes(Sentry.getCurrentScope().getScopeData().attributes);
}
