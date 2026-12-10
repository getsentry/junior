import { AsyncLocalStorage } from "node:async_hooks";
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

/** Async attribute domain consumed directly by LogTape. */
export const logContextStorage = new AsyncLocalStorage<LogAttributes>();

/** Typed context domain retained for consumers such as native Sentry scope fields. */
const typedLogContextStorage = new AsyncLocalStorage<LogContext>();

function definedLogContext(context: LogContext): LogContext {
  return Object.fromEntries(
    Object.entries(context).filter(([, value]) => value !== undefined),
  ) as LogContext;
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
// model span sets its own `gen_ai.request.model`. Logs keep both.
const LOG_ONLY_ATTRIBUTE_KEYS = ["gen_ai.agent.name", "gen_ai.request.model"];

// The Sentry SDK adds scope attributes to each span, log, and metric that
// starts in the scope, including automatic ones such as db and http.client.
function setScopeAttributes(
  scope: Sentry.Scope,
  attributes: LogAttributes,
): void {
  const scoped = { ...attributes };
  for (const key of LOG_ONLY_ATTRIBUTE_KEYS) {
    delete scoped[key];
  }
  scope.setAttributes(scoped);
}

/** Run an operation with merged context, restoring its parent on completion. */
export function runWithLogContext<T>(
  context: LogContext,
  attributes: LogAttributes,
  callback: () => T,
): T {
  return typedLogContextStorage.run(
    {
      ...typedLogContextStorage.getStore(),
      ...definedLogContext(context),
    },
    () => runWithLogAttributes(attributes, callback),
  );
}

/** Run an operation with raw attributes, restoring its parent on completion. */
export function runWithLogAttributes<T>(
  attributes: LogAttributes,
  callback: () => T,
): T {
  return Sentry.withScope((scope) => {
    setScopeAttributes(scope, attributes);
    return logContextStorage.run(
      { ...logContextStorage.getStore(), ...attributes },
      callback,
    );
  });
}

/** Merge raw attributes into the current scoped operation. */
export function updateLogAttributes(attributes: LogAttributes): void {
  const current = logContextStorage.getStore();
  if (current) {
    Object.assign(current, attributes);
  }
}

/** Merge context and attributes into the current scoped operation. */
export function updateLogContext(
  context: LogContext,
  attributes: LogAttributes,
): void {
  const currentContext = typedLogContextStorage.getStore();
  if (currentContext) {
    Object.assign(currentContext, definedLogContext(context));
  }
  const currentAttributes = logContextStorage.getStore();
  if (currentAttributes) {
    Object.assign(currentAttributes, attributes);
    setScopeAttributes(Sentry.getCurrentScope(), attributes);
  }
}

/** Read the typed context bound to the current operation. */
export function getBoundLogContext(): LogContext {
  return typedLogContextStorage.getStore() ?? {};
}

/** Read the attributes bound to the current operation. */
export function getBoundLogAttributes(): LogAttributes {
  return logContextStorage.getStore() ?? {};
}
