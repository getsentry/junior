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

export type Platform = z.output<typeof platformSchema>;
export type Actor = z.output<typeof actorSchema>;
export type SlackActor = z.output<typeof slackActorSchema>;
export type LocalActor = z.output<typeof localActorSchema>;
export type WebActor = z.output<typeof webActorSchema>;
export type SystemActor = z.output<typeof systemActorSchema>;
export type Identity = z.output<typeof identitySchema>;
export type User = z.output<typeof userSchema>;
export type Source = z.output<typeof sourceSchema>;
export type Location = z.output<typeof locationSchema>;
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
  error(
    message: string,
    metadata?: Record<string, unknown>,
    cause?: unknown,
  ): void;
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

export interface PluginModel {
  completeObject<TSchema extends ZodTypeAny>(input: {
    maxTokens?: number;
    prompt: string;
    schema: TSchema;
    system?: string;
  }): Promise<{
    costUsd?: number;
    object: z.infer<TSchema>;
  }>;
}

export interface PluginDecider {
  decide<TChoice extends string>(input: {
    criteria: Record<TChoice, string>;
    instructions: string;
    state: string;
  }): Promise<{
    choice: TChoice;
    costUsd?: number;
    probabilities?: Partial<Record<TChoice, number>>;
  }>;
}

export type PluginEmbeddingInputType = "document" | "query";

export interface PluginEmbedder {
  model: string;
  provider: string;
  embedTexts(input: {
    inputType?: PluginEmbeddingInputType;
    texts: string[];
  }): Promise<{
    costUsd?: number;
    dimensions: number;
    model: string;
    provider: string;
    vectors: number[][];
  }>;
}

export interface PluginRerankQuestion {
  criteria: { true: string; false: string };
  instructions: string;
}

export interface PluginReranker {
  rerank(input: {
    documents: string[];
    query: string;
    question?: PluginRerankQuestion;
  }): Promise<{
    costUsd?: number;
    scores: number[];
  }>;
}

export interface PluginContext {
  cache: PluginCache;
  db: unknown;
  log: PluginLogger;
  plugin: PluginMetadata;
}

interface BaseInvocationContext {
  threadId?: string;
  locationId?: string | undefined;
}

export interface SlackInvocationContext extends BaseInvocationContext {
  destination: SlackDestination;
  actor?: SlackActor | undefined;
  source: SlackSource;
}

export interface LocalInvocationContext extends BaseInvocationContext {
  destination: LocalDestination;
  actor?: LocalActor | undefined;
  source: LocalSource;
}

export interface WebInvocationContext extends BaseInvocationContext {
  destination: Destination;
  actor?: WebActor | undefined;
  source: WebSource;
}

export interface EventInvocationContext extends BaseInvocationContext {
  destination: Destination;
  actor?: Actor;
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

export function createSlackSource(input: {
  channelId: string;
  messageTs?: string | undefined;
  teamId: string;
  threadTs?: string | undefined;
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

export function createLocalSource(threadId: string): LocalSource {
  return {
    kind: "local",
    visibility: "private",
    threadId,
  };
}

export function createWebSource(
  threadId: string,
  visibility: SourceVisibility = "public",
): WebSource {
  return {
    kind: "web",
    visibility,
    threadId,
  };
}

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

export function isPrivateSource(source: Source): boolean {
  return "visibility" in source && source.visibility === "private";
}

export function getSourceKey(source: Source): string | undefined {
  switch (source.kind) {
    case "web":
    case "local":
      return source.threadId;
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

export function isSlackDestination(
  destination: Destination | undefined,
): destination is SlackDestination {
  return destination?.platform === "slack";
}
