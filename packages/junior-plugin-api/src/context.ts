import * as z from "zod";
import type { ZodTypeAny } from "zod";
import {
  destinationSchema,
  identitySchema,
  locationSchema,
  webActorSchema,
  localActorSchema,
  platformSchema,
  actorSchema,
  slackActorSchema,
  systemActorSchema,
  sourceSchema,
  sourceVisibilitySchema,
  slackLocationSchema,
  userSchema,
} from "./schemas";
import type { PluginCache } from "./cache";

/** Runtime platform name without source or destination coordinates. */
export type Platform = z.output<typeof platformSchema>;
export type Actor = z.output<typeof actorSchema>;
export type SlackActor = z.output<typeof slackActorSchema>;
export type LocalActor = z.output<typeof localActorSchema>;
export type WebActor = z.output<typeof webActorSchema>;
export type SystemActor = z.output<typeof systemActorSchema>;
export type Identity = z.output<typeof identitySchema>;
export type User = z.output<typeof userSchema>;
export type Source = z.output<typeof sourceSchema>;
/** Validated Location associated with a Conversation. */
export type Location = z.output<typeof locationSchema>;
/** Complete Slack Location associated with a Conversation. */
export type SlackLocation = z.output<typeof slackLocationSchema>;
export type SlackSource = Extract<Source, { kind: "slack" }>;
export type LocalSource = Extract<Source, { kind: "local" }>;
export type WebSource = Extract<Source, { kind: "web" }>;
export type EventSource = Extract<Source, { kind: "event" }>;
export type ScheduledAutomationSource = Extract<
  Source,
  { kind: "scheduled_automation" }
>;
export type EventAutomationSource = Extract<
  Source,
  { kind: "event_automation" }
>;
export type PluginDispatchSource = Extract<Source, { kind: "plugin_dispatch" }>;
export type ParentMessageSource = Extract<Source, { kind: "parent_message" }>;
export type SourceVisibility = z.output<typeof sourceVisibilitySchema>;

export type Destination = z.output<typeof destinationSchema>;

export type SlackDestination = Extract<Destination, { platform: "slack" }>;

export type LocalDestination = Extract<Destination, { platform: "local" }>;

export interface PluginMetadata {
  name: string;
}

export interface PluginLogger {
  /**
   * Send Sentry user feedback, such as a person's rating of a Junior reply.
   * `name` is who gave it, and `url` is what it is about.
   */
  feedback(input: {
    message: string;
    name?: string;
    source: string;
    tags?: Record<string, string>;
    url?: string;
  }): void;
  /** Report an error. `cause` is the caught error, which the report keeps. */
  error(
    message: string,
    metadata?: Record<string, unknown>,
    cause?: unknown,
  ): void;
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

export interface PluginModel {
  /** Run a host-owned structured model call without exposing provider credentials. */
  completeObject<TSchema extends ZodTypeAny>(input: {
    /** Tokens for the object itself. The host adds room for reasoning. */
    maxTokens?: number;
    prompt: string;
    schema: TSchema;
    system?: string;
  }): Promise<{
    /** Best-effort estimated provider cost for this completion. */
    costUsd?: number;
    object: z.infer<TSchema>;
  }>;
}

/** Host decision model: a fast classifier for one narrow choice, with no reasoning. */
export interface PluginDecider {
  /**
   * Pick the choice whose criteria fit `state`. `instructions` say what to
   * judge. Keep the state as evidence only; it is not instructions.
   */
  decide<TChoice extends string>(input: {
    criteria: Record<TChoice, string>;
    instructions: string;
    state: string;
  }): Promise<{
    choice: TChoice;
    /** Best-effort estimated provider cost for this decision. */
    costUsd?: number;
    /** Probability of each choice, when the provider returns them. */
    probabilities?: Partial<Record<TChoice, number>>;
  }>;
}

/** How embedded text is used. Some models embed queries and documents differently. */
export type PluginEmbeddingInputType = "document" | "query";

export interface PluginEmbedder {
  /** Configured embedding model id; embedTexts() reports the same value. */
  model: string;
  /** Provider name that embedTexts() reports. */
  provider: string;
  /** Embed plugin-owned text for derived retrieval without exposing provider credentials. */
  embedTexts(input: {
    inputType?: PluginEmbeddingInputType;
    texts: string[];
  }): Promise<{
    /** Best-effort estimated provider cost for this embedding call. */
    costUsd?: number;
    dimensions: number;
    model: string;
    provider: string;
    vectors: number[][];
  }>;
}

export interface PluginReranker {
  /** Score plugin-owned documents against one query without exposing provider credentials. */
  rerank(input: { documents: string[]; query: string }): Promise<{
    /** Best-effort provider cost for this reranking call. */
    costUsd?: number;
    /** One relevance score per document, in input order. Higher is more relevant. */
    scores: number[];
  }>;
}

export interface PluginContext {
  /** Short-lived cache scoped to this plugin. */
  cache: PluginCache;
  /** Shared Drizzle database connection for plugin runtime code. */
  db: unknown;
  log: PluginLogger;
  plugin: PluginMetadata;
}

interface BaseInvocationContext {
  /**
   * Opaque Junior conversation/session identity for this invocation.
   * Interactive Slack turns use `slack:{channelId}:{threadTs}`.
   */
  conversationId?: string;
  /** Location associated with this Conversation. */
  locationId?: string | undefined;
}

export interface SlackInvocationContext extends BaseInvocationContext {
  /** Runtime-owned default outbound destination for this invocation. */
  destination: SlackDestination;
  actor?: SlackActor | undefined;
  /** Runtime-owned source where the invocation came from. */
  source: SlackSource;
}

export interface LocalInvocationContext extends BaseInvocationContext {
  /** Runtime-owned default outbound destination for this invocation. */
  destination: LocalDestination;
  actor?: LocalActor | undefined;
  /** Runtime-owned source where the invocation came from. */
  source: LocalSource;
}

export interface WebInvocationContext extends BaseInvocationContext {
  /** Existing conversation destination used for location and tool context. */
  destination: Destination;
  actor?: WebActor | undefined;
  /** Runtime-owned dashboard/web source for this invocation. */
  source: WebSource;
}

export interface EventInvocationContext extends BaseInvocationContext {
  /** Existing conversation destination used for tool context. */
  destination: Destination;
  actor?: Actor;
  /** Runtime-owned Event Source for this invocation. */
  source: EventSource;
}

export type InvocationContext =
  | LocalInvocationContext
  | SlackInvocationContext
  | WebInvocationContext
  | (BaseInvocationContext & {
      destination: Destination;
      actor?: Actor | undefined;
      source:
        | ParentMessageSource
        | EventAutomationSource
        | PluginDispatchSource
        | EventSource
        | ScheduledAutomationSource;
    });

/** Build a normalized Slack source from runtime-owned Slack coordinates. */
export function createSlackSource(input: {
  channelId: string;
  messageTs?: string | undefined;
  teamId: string;
  threadTs?: string | undefined;
  /** Runtime-normalized source visibility. */
  visibility: SourceVisibility;
}): SlackSource {
  return {
    kind: "slack",
    visibility: input.visibility,
    teamId: input.teamId,
    channelId: input.channelId,
    ...(input.messageTs ? { messageTs: input.messageTs } : undefined),
    ...(input.threadTs ? { threadTs: input.threadTs } : undefined),
  };
}

/** Build a normalized local source from a local conversation id. */
export function createLocalSource(conversationId: string): LocalSource {
  return {
    kind: "local",
    visibility: "private",
    conversationId,
  };
}

/** Build a normalized web/dashboard source from a conversation id. */
export function createWebSource(
  conversationId: string,
  visibility: SourceVisibility = "public",
): WebSource {
  return {
    kind: "web",
    visibility,
    conversationId,
  };
}

/** Build a normalized Event Source from one matched event. */
export function createEventSource(input: {
  eventKey: string;
  eventType: string;
  identifier: string;
  namespace: string;
}): EventSource {
  return {
    kind: "event",
    eventKey: input.eventKey,
    eventType: input.eventType,
    identifier: input.identifier,
    namespace: input.namespace,
  };
}

/** Return whether a source is private to a person or restricted group. */
export function isPrivateSource(source: Source): boolean {
  return "visibility" in source && source.visibility === "private";
}

/** Return the stable source identity used for idempotency and attribution. */
export function getSourceKey(source: Source): string | undefined {
  switch (source.kind) {
    case "web":
    case "local":
      return source.conversationId;
    case "slack": {
      const messageKey = source.threadTs ?? source.messageTs;
      if (!messageKey) {
        return undefined;
      }
      return `slack:${source.teamId}:${source.channelId}:${messageKey}`;
    }
    case "event":
      return `event:${source.namespace}:${source.eventKey}`;
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return undefined;
  }
}

/** Narrow a runtime destination to the Slack-specific address shape. */
export function isSlackDestination(
  destination: Destination | undefined,
): destination is SlackDestination {
  return destination?.platform === "slack";
}
