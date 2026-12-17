import * as z from "zod";
import type { User } from "./context";

const threadEventNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/);

export const threadEventIconSchema = z.enum([
  "activity",
  "brain",
  "calendar",
  "check",
  "database",
  "info",
  "key",
  "link",
  "sparkles",
  "warning",
]);

const threadEventDetailSchema = z
  .object({
    content: z
      .string()
      .min(1)
      .max(32 * 1024)
      .optional(),
    description: z.string().trim().min(1).max(2_000).optional(),
    metadata: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
    title: z.string().trim().min(1).max(4_000),
  })
  .strict();

export const threadEventPresentationSchema = z
  .object({
    details: z.array(threadEventDetailSchema).max(100).optional(),
    icon: threadEventIconSchema.optional(),
    preview: z.string().trim().min(1).max(500).optional(),
    title: z.string().trim().min(1).max(120),
  })
  .strict();

export type ThreadEventPresentation = z.output<
  typeof threadEventPresentationSchema
>;

export interface PluginThreadEventValue {
  readonly data: Record<string, unknown>;
  readonly definition: PluginThreadEventDefinition;
}

export interface PluginThreadEventDefinition {
  readonly eventName: string;
  readonly version: number;
  parse(data: unknown): Record<string, unknown>;
  renderEvent(
    data: Record<string, unknown>,
  ): ThreadEventPresentation | undefined;
}

export interface DefinedThreadEvent<
  TInput,
> extends PluginThreadEventDefinition {
  (data: TInput): PluginThreadEventValue;
}

export function defineThreadEvent<
  TSchema extends z.ZodType<Record<string, unknown>>,
>(definition: {
  name: string;
  version: number;
  schema: TSchema;
  renderEvent(
    event: z.output<TSchema>,
  ): z.input<typeof threadEventPresentationSchema> | undefined;
}): DefinedThreadEvent<z.input<TSchema>> {
  const identity = z
    .object({
      name: threadEventNameSchema,
      version: z.number().int().positive(),
    })
    .strict()
    .parse({ name: definition.name, version: definition.version });
  let eventDefinition: DefinedThreadEvent<z.input<TSchema>>;
  const createEvent = (data: z.input<TSchema>): PluginThreadEventValue => ({
    data: definition.schema.parse(data),
    definition: eventDefinition,
  });
  eventDefinition = Object.assign(createEvent, {
    eventName: identity.name,
    version: identity.version,
    parse(data: unknown) {
      return definition.schema.parse(data);
    },
    renderEvent(data: Record<string, unknown>) {
      const parsed = definition.schema.parse(data);
      const presentation = definition.renderEvent(parsed);
      return presentation === undefined
        ? undefined
        : threadEventPresentationSchema.parse(presentation);
    },
  });
  return eventDefinition;
}

export interface PluginThreadEvents {
  emit(event: PluginThreadEventValue): Promise<void>;
}

export interface PluginThreadEventCostDay {
  costUsd: number;
  date: string;
  events: number;
}

export interface PluginThreadEventRecord {
  content: Record<string, unknown>;
  createdAt: string;
  seq: number;
  turnId?: string;
  version: number;
}

export interface PluginThreadEventReader {
  list(input: {
    threadId: string;
    eventName: string;
    viewer: User;
  }): Promise<PluginThreadEventRecord[] | undefined>;
}

export interface PluginTurnEventReader {
  list(input: { eventName: string }): Promise<PluginThreadEventRecord[]>;
}

export const pluginModelCostEventNames = {
  afterToolExecute: "after_tool_execute_model_called",
  task: "task_model_called",
  tool: "tool_model_called",
  userPrompt: "user_prompt_model_called",
} as const;

export function isPluginModelCostEventName(eventName: string): boolean {
  return (Object.values(pluginModelCostEventNames) as string[]).includes(
    eventName,
  );
}

export interface PluginThreadEventStats {
  costsByDay(input: {
    days: 7 | 30 | 90;
    eventName: string;
  }): Promise<PluginThreadEventCostDay[]>;
  costsByHour(input: {
    eventName: string;
    hours?: number;
  }): Promise<PluginThreadEventCostDay[]>;
}
