import * as z from "zod";
import type {
  Destination,
  Platform,
  PluginContext,
  PluginEmbedder,
  PluginModel,
  PluginReranker,
  Actor,
  Identity,
  Source,
  User,
} from "./context";
import type { PluginState } from "./state";
import type { PluginThreadEvents } from "./thread-events";

const promptContextKindSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_-]*$/);

export const promptMessageSchema = z
  .object({
    text: z.string().trim().min(1).max(8_000),
  })
  .strict();

export type PromptMessage = z.output<typeof promptMessageSchema>;

export const promptContextSchema = z
  .object({
    kind: promptContextKindSchema,
    version: z.number().int().positive(),
    content: z.record(z.string(), z.unknown()),
  })
  .strict();

export type PromptContext = z.output<typeof promptContextSchema>;

export interface PromptContextContribution {
  context: PromptContext;
  renderPrompt(): string;
}

export function definePromptContext<
  TSchema extends z.ZodType<Record<string, unknown>>,
>(definition: {
  kind: string;
  version: number;
  schema: TSchema;
  renderPrompt(content: z.output<TSchema>): string;
}): (content: z.input<TSchema>) => PromptContextContribution {
  const identity = promptContextSchema
    .pick({ kind: true, version: true })
    .parse({ kind: definition.kind, version: definition.version });
  return (content) => {
    const parsed = definition.schema.parse(content);
    return {
      context: { ...identity, content: parsed },
      renderPrompt: () => definition.renderPrompt(parsed),
    };
  };
}

export type UserPromptContribution = PromptMessage | PromptContextContribution;

export type SystemPromptBuildContext = Pick<PluginContext, "log" | "plugin"> & {
  platform: Platform;
};

export type PromptHistoryContext = PromptContext & {
  loadedAtMs: number;
};

export interface PromptHistory {
  startedAtMs?: number;
  contexts: PromptHistoryContext[];
}

export type PromptHistoryMessage =
  | { type: "input" }
  | { type: "context" | "summary"; contributions: string[] }
  | { type: "tool_result"; tool_name: string; is_error: boolean };

export type UserPromptContext = Pick<PluginContext, "db" | "log" | "plugin"> & {
  threadId?: string;
  destination: Destination;
  embedder: PluginEmbedder;
  events?: PluginThreadEvents;
  model: PluginModel;
  reranker: PluginReranker;
  setSpanAttributes(attributes: Record<string, number>): void;
  locationId?: string | undefined;
  loadHistory?(): Promise<PromptHistory>;
  historyMessages?(): PromptHistoryMessage[];
  actor?: Actor | undefined;
  source: Source;
  state: PluginState;
  text: string;
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
};
