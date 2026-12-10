import { normalizeIdentityEmail } from "@/chat/identities/identity";
import * as Sentry from "@/chat/sentry";

export type LogAttributeValue = string | number | boolean | string[];
export type LogAttributes = Record<string, LogAttributeValue>;

/** Provider-neutral correlation data inherited by logs and spans in an operation. */
export interface LogContext {
  conversationId?: string | undefined;
  /** The root of the Conversation tree. Equals `conversationId` on a root. */
  rootConversationId?: string | undefined;
  platform?: string | undefined;
  requestId?: string | undefined;
  messageConversationId?: string | undefined;
  destinationName?: string | undefined;
  /** The accountable person: the user Actor, or the delegated credential owner. */
  userId?: string | undefined;
  userName?: string | undefined;
  userEmail?: string | undefined;
  userFullName?: string | undefined;
  runId?: string | undefined;
  /** The core Turn whose step runs. */
  turnId?: string | undefined;
  /** The Turn engine that runs the work: `main` or `core`. */
  turnEngine?: "main" | "core";
  /** Kind of the Source that started the Turn, such as `slack` or `event`. */
  turnSourceKind?: string | undefined;
  /** Types of the Turn's Event inputs, sorted and comma-joined. */
  eventType?: string | undefined;
  /** Who acted: `user` or `system`. */
  actorType?: string;
  actorId?: string;
  /** Why delegated credentials were allowed, and for which Automation. */
  taskId?: string;
  credentialAllowedWhen?: string;
  assistantUserName?: string;
  modelId?: string | undefined;
  skillName?: string;
  httpMethod?: string;
  httpPath?: string;
  urlFull?: string;
  userAgent?: string | undefined;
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

/** Convert provider-neutral domain context to stable telemetry attributes. */
export function logContextToAttributes(context: LogContext): LogAttributes {
  return definedAttributes({
    "gen_ai.conversation.id": context.conversationId,
    "app.conversation.root_id": context.rootConversationId,
    "app.platform": context.platform,
    "app.request.id": context.requestId,
    "messaging.system":
      context.platform === "slack" ? "slack" : context.platform,
    "messaging.message.conversation_id": context.messageConversationId,
    "messaging.destination.name": context.destinationName,
    "user.id": context.userId,
    "user.name": context.userName,
    "user.email": normalizeIdentityEmail(context.userEmail),
    "user.full_name": context.userFullName,
    "app.run.id": context.runId,
    "app.turn.id": context.turnId,
    "app.turn.engine": context.turnEngine,
    "app.turn.source_kind": context.turnSourceKind,
    "app.event.event_type": context.eventType,
    "app.actor.type": context.actorType,
    "app.actor.id": context.actorId,
    "app.task.id": context.taskId,
    "app.credential.allowed_when": context.credentialAllowedWhen,
    "gen_ai.agent.name": context.assistantUserName,
    "gen_ai.request.model": context.modelId,
    "app.skill.name": context.skillName,
    "http.request.method": context.httpMethod,
    "url.path": context.httpPath,
    "url.full": context.urlFull,
    "user_agent.original": context.userAgent,
  });
}

// OTel gives `gen_ai.agent.name` to agent and tool spans only, and each
// model span sets its own `gen_ai.request.model`. The SDK adds scope
// attributes to every span, so these two stay in the scope's processing
// metadata, which the SDK never sends. The key also marks a bound scope.
const LOG_ONLY_ATTRIBUTE_KEYS = new Set([
  "gen_ai.agent.name",
  "gen_ai.request.model",
]);
const LOG_ONLY_METADATA_KEY = "juniorLogOnlyAttributes";

function bindAttributes(scope: Sentry.Scope, attributes: LogAttributes): void {
  const scoped: LogAttributes = {};
  const logOnly: LogAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    (LOG_ONLY_ATTRIBUTE_KEYS.has(key) ? logOnly : scoped)[key] = value;
  }
  scope.setAttributes(scoped);
  scope.setSDKProcessingMetadata({ [LOG_ONLY_METADATA_KEY]: logOnly });
}

/**
 * Run an operation in a forked Sentry scope that holds the attributes. The
 * SDK adds them to each span, log, and metric that starts in the scope.
 */
export function runWithLogAttributes<T>(
  attributes: LogAttributes,
  callback: () => T,
): T {
  return Sentry.withScope((scope) => {
    bindAttributes(scope, attributes);
    return callback();
  });
}

/**
 * Add attributes to the current scope, when an operation bound one. Inside
 * a span, the current scope is the span's own, so they end with the span.
 */
export function updateLogAttributes(attributes: LogAttributes): void {
  const scope = Sentry.getCurrentScope();
  if (LOG_ONLY_METADATA_KEY in scope.getScopeData().sdkProcessingMetadata) {
    bindAttributes(scope, attributes);
  }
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

/** Read the attributes bound to the current operation. */
export function getBoundLogAttributes(): LogAttributes {
  const data = Sentry.getCurrentScope().getScopeData();
  const logOnly = data.sdkProcessingMetadata[LOG_ONLY_METADATA_KEY];
  if (logOnly === undefined) return {};
  return { ...toLogAttributes(data.attributes), ...toLogAttributes(logOnly) };
}
