import * as z from "zod";
import type { PluginThreadAnnotations } from "./annotations";
import type { PluginCodeChanges } from "./code";
import type { PluginThreadChanges } from "./thread-changes";
import type {
  PluginThreadEvents,
  PluginTurnEventReader,
} from "./thread-events";
import type { PluginContext, PluginEmbedder, PluginModel } from "./context";
import type { EventPublisher } from "./events";
import type { PluginThreadInboxItems } from "./inbox-items";
import type { RouteRegistrationHookContext } from "./operations";
import {
  destinationSchema,
  actorSchema,
  nonBlankStringSchema,
  sourceSchema,
} from "./schemas";
import type { PluginState } from "./state";

export const pluginRunTranscriptProvenanceSchema = z
  .object({
    authority: z.enum(["instruction", "context"]),
    actor: actorSchema.optional(),
  })
  .strict();

export const pluginRunTranscriptEntrySchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("message"),
      role: z.enum(["user", "assistant"]),
      text: z.string().min(1),
      provenance: pluginRunTranscriptProvenanceSchema.optional(),
      isRunActor: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("toolResult"),
      toolName: z.string().min(1),
      isError: z.boolean(),
      text: z.string().min(1).optional(),
    })
    .strict(),
]);

export type PluginRunTranscriptProvenance = z.output<
  typeof pluginRunTranscriptProvenanceSchema
>;

export const pluginRunContextSchema = z
  .object({
    actorUserId: z.string().min(1).optional(),
    completedAtMs: z.number().finite(),
    threadId: z.string().min(1),
    destination: destinationSchema,
    locationId: z.string().min(1).optional(),
    actors: z.array(actorSchema),
    actor: actorSchema.optional(),
    runId: z.string().min(1),
    source: sourceSchema,
    transcript: z.array(pluginRunTranscriptEntrySchema),
  })
  .strict();

export type PluginRunTranscriptEntry = z.output<
  typeof pluginRunTranscriptEntrySchema
>;

export type PluginRunContext = z.output<typeof pluginRunContextSchema>;

export interface PluginTaskContext extends PluginContext {
  embedder: PluginEmbedder;
  events: PluginThreadEvents;
  id: string;
  model: PluginModel;
  name: string;
  run: {
    load(): Promise<PluginRunContext>;
  };
  state: PluginState;
  tasks: PluginTaskStarter;
  threadId: string;
  turnEvents: PluginTurnEventReader;
  turnId: string;
}

export interface PluginSessionTaskDefinition {
  everyTurn?: boolean;
  payload?: undefined;
  trigger?: "turn_started" | "turn_completed" | "turn_ended";
  run(ctx: PluginTaskContext): Promise<void> | void;
}

export interface PluginStartedTaskContext<
  Payload = unknown,
> extends PluginContext {
  annotations: PluginThreadAnnotations;
  codeChanges: PluginCodeChanges;
  threadChanges: PluginThreadChanges;
  events: EventPublisher;
  inboxItems: PluginThreadInboxItems;
  lastDelivery: boolean;
  name: string;
  payload: Payload;
  state: PluginState;
  tasks: PluginTaskStarter;
  users: RouteRegistrationHookContext["users"];
}

export interface PluginStartedTaskDefinition<
  Schema extends z.ZodType = z.ZodType,
> {
  payload: Schema;
  run(ctx: PluginStartedTaskContext<z.output<Schema>>): Promise<void> | void;
}

export type PluginTaskDefinition =
  | PluginSessionTaskDefinition
  | PluginStartedTaskDefinition;

export type PluginTasks = Record<string, PluginTaskDefinition>;

export const pluginTaskStartInputSchema = z
  .object({
    key: nonBlankStringSchema.max(500),
    name: nonBlankStringSchema,
    delaySeconds: z.number().int().positive().optional(),
    payload: z.unknown(),
  })
  .strict();

export type PluginTaskStartInput = z.output<typeof pluginTaskStartInputSchema>;

export interface PluginTaskStarter {
  start(input: PluginTaskStartInput): Promise<void>;
}
