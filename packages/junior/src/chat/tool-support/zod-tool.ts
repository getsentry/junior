import * as z from "zod";
import type { ZodTypeAny } from "zod";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type {
  ActionDescription,
  AnyToolDefinition,
  JsonSchemaObject,
  ToolExecuteOptions,
} from "@/chat/tool-support/definition";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

type ZodToolDefinitionBase<TInputSchema extends ZodTypeAny> = Pick<
  AnyToolDefinition,
  | "approvalMode"
  | "identity"
  | "source"
  | "description"
  | "exposure"
  | "annotations"
  | "promptSnippet"
  | "promptGuidelines"
  | "executionMode"
> & {
  describeProposal?(input: z.output<TInputSchema>): string;
  guardian?(
    input: z.output<TInputSchema>,
  ): ActionDescription | undefined | Promise<ActionDescription | undefined>;
  inputSchema: TInputSchema;
  prepareArguments?: (args: unknown) => z.input<TInputSchema>;
  resolveApprovalMetadata?(
    input: z.output<TInputSchema>,
  ): ReturnType<NonNullable<AnyToolDefinition["resolveApprovalMetadata"]>>;
};

type StructuredToolExecuteResult<TOutputSchema extends ZodTypeAny> =
  | z.input<TOutputSchema>
  | StructuredToolResultEnvelope<z.input<TOutputSchema>>;

/** Tool result that carries model-visible content and typed details. */
export interface StructuredToolResultEnvelope<TDetails> {
  content: Array<TextContent | ImageContent>;
  details: TDetails;
}

export interface ContentOnlyToolResult {
  content: Array<TextContent | ImageContent>;
  details?: never;
}

/**
 * Structured mode, the default. `outputSchema` describes the success value,
 * and `execute` returns that object. The helper derives model content,
 * transcript details, telemetry, and success metadata from it.
 * `privateTraceResult` may select only static, public, or non-conversation
 * data. Omit it for metadata-only traces, and return `undefined` to record
 * nothing.
 */
type StructuredZodToolDefinition<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends StructuredToolExecuteResult<TOutputSchema>,
> = ZodToolDefinitionBase<TInputSchema> & {
  outputSchema: TOutputSchema;
  privateTraceResult?(result: z.output<TOutputSchema>): unknown;
  execute?: (
    input: z.output<TInputSchema>,
    options: ToolExecuteOptions,
  ) => Promise<TExecuteResult> | TExecuteResult;
};

/**
 * Native content mode, only when native model content is the contract, such
 * as MCP images. It has no `outputSchema` and returns `{ content }`. A
 * provider bridge records its own trace before it adapts to this shape.
 */
type ContentZodToolDefinition<TInputSchema extends ZodTypeAny> =
  ZodToolDefinitionBase<TInputSchema> & {
    outputSchema?: undefined;
    execute?: (
      input: z.output<TInputSchema>,
      options: ToolExecuteOptions,
    ) => Promise<ContentOnlyToolResult> | ContentOnlyToolResult;
  };

type ZodToolDefinition<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends StructuredToolExecuteResult<TOutputSchema>,
> =
  | StructuredZodToolDefinition<TInputSchema, TOutputSchema, TExecuteResult>
  | ContentZodToolDefinition<TInputSchema>;

type ParsedStructuredToolExecuteResult<
  TOutputSchema extends ZodTypeAny,
  TExecuteResult,
> =
  TExecuteResult extends StructuredToolResultEnvelope<unknown>
    ? StructuredToolResultEnvelope<z.output<TOutputSchema>>
    : z.output<TOutputSchema>;

type StructuredZodTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult,
> = Omit<
  AnyToolDefinition,
  "inputSchema" | "outputSchema" | "prepareArguments" | "execute"
> & {
  inputSchema: JsonSchemaObject;
  outputSchema: JsonSchemaObject;
  prepareArguments(args: unknown): z.output<TInputSchema>;
  execute?: (
    input: unknown,
    options: ToolExecuteOptions,
  ) =>
    | Promise<ParsedStructuredToolExecuteResult<TOutputSchema, TExecuteResult>>
    | ParsedStructuredToolExecuteResult<TOutputSchema, TExecuteResult>;
};

type ContentZodTool<TInputSchema extends ZodTypeAny> = Omit<
  AnyToolDefinition,
  "inputSchema" | "outputSchema" | "prepareArguments" | "execute"
> & {
  inputSchema: JsonSchemaObject;
  outputSchema?: undefined;
  prepareArguments(args: unknown): z.output<TInputSchema>;
  execute?: (
    input: unknown,
    options: ToolExecuteOptions,
  ) => Promise<ContentOnlyToolResult> | ContentOnlyToolResult;
};

function isContentOnlyToolResult(
  value: unknown,
): value is ContentOnlyToolResult {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray((value as { content?: unknown }).content) &&
    !("details" in value)
  );
}

function isStructuredToolResultEnvelope(
  value: unknown,
): value is StructuredToolResultEnvelope<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray((value as { content?: unknown }).content) &&
    "details" in value
  );
}

function parseToolContent(
  content: Array<TextContent | ImageContent>,
): Array<TextContent | ImageContent> {
  for (const item of content) {
    if (
      !item ||
      typeof item !== "object" ||
      (item.type === "text"
        ? typeof item.text !== "string"
        : item.type === "image"
          ? typeof item.data !== "string" || typeof item.mimeType !== "string"
          : true)
    ) {
      throw new TypeError(
        "zodTool() content must contain valid text or image items.",
      );
    }
  }
  return content;
}

function formatZodPath(path: readonly PropertyKey[]): string {
  return path.length > 0 ? path.map(String).join(".") : "root";
}

function formatToolInputError(error: z.ZodError): string {
  const details = error.issues
    .slice(0, 5)
    .map((issue) => `${formatZodPath(issue.path)}: ${issue.message}`)
    .join("; ");
  return `Invalid tool arguments: ${details || "input did not match schema"}`;
}

/** Parse tool input with its Zod schema, as a model-repairable error on failure. */
export function parseToolInput<TInputSchema extends ZodTypeAny>(
  schema: TInputSchema,
  args: unknown,
): z.output<TInputSchema> {
  const result = schema.safeParse(args);
  if (!result.success) {
    throw new ToolInputError(formatToolInputError(result.error), {
      cause: result.error,
    });
  }
  return result.data;
}

type StaticZodToolInput<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny | undefined,
> = Omit<ZodToolDefinitionBase<TInputSchema>, "resolveApprovalMetadata"> & {
  outputSchema?: TOutputSchema;
  privateTraceResult?(
    result: TOutputSchema extends ZodTypeAny ? z.output<TOutputSchema> : never,
  ): unknown;
};

/**
 * Model-facing part of a Zod tool. The tool registry reads it with no run
 * context; a tool factory adds the run-bound `execute`.
 */
export type StaticZodToolDefinition<
  TInputSchema extends ZodTypeAny = ZodTypeAny,
  TOutputSchema extends ZodTypeAny | undefined = ZodTypeAny | undefined,
> = StaticZodToolInput<TInputSchema, TOutputSchema> & {
  outputSchema: TOutputSchema;
};

/** Declare the static definition of a Zod tool once, for the registry and its factory. */
export function zodToolDefinition<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny | undefined = undefined,
>(
  definition: StaticZodToolInput<TInputSchema, TOutputSchema>,
): StaticZodToolDefinition<TInputSchema, TOutputSchema> {
  // A content-only tool has no output schema, so `outputSchema` is undefined.
  return definition as StaticZodToolDefinition<TInputSchema, TOutputSchema>;
}

// A pure memo, not state: a Zod schema never changes, so neither does its
// JSON Schema. Tool factories bind the same schemas on every Turn, and the
// conversion was a large part of a Turn's CPU. Do not change a result: every
// tool with that schema shares it.
// ast-grep-ignore: no-module-state -- pure memo keyed on immutable schemas
const modelJsonSchemas = new WeakMap<ZodTypeAny, JsonSchemaObject>();

function toModelJsonSchema(
  schema: ZodTypeAny,
  field: "inputSchema" | "outputSchema",
): JsonSchemaObject {
  const memo = modelJsonSchemas.get(schema);
  if (memo) return memo;
  let jsonSchema: JsonSchemaObject;
  try {
    jsonSchema = z.toJSONSchema(schema) as JsonSchemaObject;
  } catch (error) {
    throw new TypeError(
      `zodTool() ${field} must be representable as JSON Schema.`,
      { cause: error },
    );
  }
  modelJsonSchemas.set(schema, jsonSchema);
  return jsonSchema;
}

/**
 * Define a Junior-owned tool with Zod input parsing and JSON Schema parameters.
 */
export function zodTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends StructuredToolExecuteResult<TOutputSchema>,
>(
  definition: StructuredZodToolDefinition<
    TInputSchema,
    TOutputSchema,
    TExecuteResult
  >,
): StructuredZodTool<TInputSchema, TOutputSchema, TExecuteResult>;
export function zodTool<TInputSchema extends ZodTypeAny>(
  definition: ContentZodToolDefinition<TInputSchema>,
): ContentZodTool<TInputSchema>;
export function zodTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends StructuredToolExecuteResult<TOutputSchema>,
>(
  definition: ZodToolDefinition<TInputSchema, TOutputSchema, TExecuteResult>,
): AnyToolDefinition {
  const { inputSchema, outputSchema, prepareArguments, execute, ...toolDef } =
    definition;
  const modelInputSchema = toModelJsonSchema(inputSchema, "inputSchema");
  const modelOutputSchema = outputSchema
    ? toModelJsonSchema(outputSchema, "outputSchema")
    : undefined;
  return {
    ...toolDef,
    inputSchema: modelInputSchema,
    ...(modelOutputSchema ? { outputSchema: modelOutputSchema } : undefined),
    prepareArguments(args) {
      return parseToolInput(
        inputSchema,
        prepareArguments ? prepareArguments(args) : args,
      );
    },
    ...(execute
      ? {
          async execute(input, options) {
            const result = await execute(
              input as z.output<TInputSchema>,
              options,
            );
            if (!outputSchema) {
              if (isContentOnlyToolResult(result)) {
                return result;
              }
              throw new TypeError(
                "zodTool() content-only tools must return { content } without details.",
              );
            }
            if (isStructuredToolResultEnvelope(result)) {
              return {
                content: parseToolContent(result.content),
                details: outputSchema.parse(result.details),
              };
            }
            return outputSchema.parse(result);
          },
        }
      : undefined),
  };
}
