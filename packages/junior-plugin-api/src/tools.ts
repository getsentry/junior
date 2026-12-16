import type {
  Actor,
  Identity,
  InvocationContext,
  PluginContext,
  PluginDecider,
  PluginEmbedder,
  PluginModel,
  User,
} from "./context";
import type { PluginCredentialSubject } from "./credentials";
import type { PluginAnnotations } from "./annotations";
import type { PluginCodeChanges } from "./code";
import type { RelatedWorkThread } from "./related-work";
import {
  annotatedObjectSchema,
  type ObjectSubject,
} from "./object-annotations";
import type { EventMatch, WatchResult, SubscribableResource } from "./events";
import type { PluginCache } from "./cache";
import type { PluginState } from "./state";
import * as z from "zod";
import type { ZodTypeAny } from "zod";

export interface PluginEnv {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface PluginDecision {
  deny(reason: string): void;
  redirect(message: string, options?: { reason?: string }): void;
  replaceInput(input: Record<string, unknown>): void;
}

export interface PluginToolResultDecision {
  deny(reason: string): void;
  nudge(message: string): void;
}

export class PluginToolInputError extends Error {
  readonly reason: string | undefined;

  constructor(message: string, options?: { cause?: unknown; reason?: string }) {
    super(message, options);
    this.name = "PluginToolInputError";
    this.reason = options?.reason;
  }
}

export interface PluginSandbox {
  juniorRoot: string;
  root: string;
  readFile(path: string): Promise<Uint8Array | null>;
  run(input: {
    args?: string[];
    cmd: string;
    cwd?: string;
    env?: Record<string, string>;
    signal?: AbortSignal;
    sudo?: boolean;
  }): Promise<{
    exitCode: number;
    stderr: string;
    stdout: string;
  }>;
  writeFile(input: {
    content: string | Uint8Array;
    mode?: number;
    path: string;
  }): Promise<void>;
  writeFileStream(input: {
    bytes: number;
    open(): Promise<ReadableStream<Uint8Array>>;
    path: string;
  }): Promise<void>;
}

export interface PluginEgress {
  fetch(input: {
    operation: string;
    provider: string;
    request: Request;
  }): Promise<Response>;
}

export interface PluginPublicImages {
  publishImage(input: { body: Uint8Array; expiresInMs?: number }): Promise<{
    url: string;
    expiresAt?: string;
  }>;
  unpublishImage(url: string): Promise<void>;
}

export const pluginToolContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }).strict(),
  z
    .object({
      type: z.literal("image"),
      data: z.string(),
      mimeType: z.string(),
    })
    .strict(),
]);

export type PluginToolContent = z.output<typeof pluginToolContentSchema>;

export interface PluginToolOutputEnvelope<TDetails = unknown> {
  content: PluginToolContent[];
  details: TDetails;
}

export type PluginMcpContent = PluginToolContent;

export type PluginMcpToolSuccess = {
  content: PluginMcpContent[];
  status: "success";
  structuredContent?: unknown;
};

export type PluginMcpAuthorizationPending = {
  status: "authorization_pending";
};

export type PluginMcpToolError = {
  message: string;
  status: "error";
};

export type PluginMcpToolResult =
  | PluginMcpAuthorizationPending
  | PluginMcpToolError
  | PluginMcpToolSuccess;

export interface PluginMcp {
  callTool(input: {
    arguments?: Record<string, unknown>;
    name: string;
    toolCallId?: string;
  }): Promise<PluginMcpToolResult>;
  prepare(): Promise<"authorization_pending" | "ready">;
}

export type PluginViewerMcpToolResult =
  | PluginMcpToolError
  | PluginMcpToolSuccess
  | { status: "not_connected" };

export interface PluginViewerMcp {
  callTool(input: {
    arguments?: Record<string, unknown>;
    name: string;
  }): Promise<PluginViewerMcpToolResult>;
}

export type WorkspaceFinalize = () => Promise<void> | void;

export interface WorkspacePrepareHookContext extends PluginContext {
  repos: Array<{
    path: string;
    repo: string;
  }>;
  sandbox: PluginSandbox;
}

export interface SandboxPrepareHookContext extends PluginContext {
  actor?: Actor | undefined;
  sandbox: PluginSandbox;
}

export interface CommandEnvHookContext extends PluginContext {
  env: PluginEnv;
  juniorRoot: string;
  actor?: Actor | undefined;
  actors?: Actor[];
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
}

export interface BeforeToolExecuteHookContext extends PluginContext {
  decision: PluginDecision;
  env: PluginEnv;
  juniorRoot: string;
  actor?: Actor | undefined;
  actors?: Actor[];
  tool: {
    input: Record<string, unknown>;
    name: string;
  };
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
  workspaces: PluginWorkspaceToolContext;
}

export interface AfterToolExecuteHookContext extends PluginContext {
  decision: PluginToolResultDecision;
  decider: PluginDecider;
  model: PluginModel;
  sandbox: PluginSandbox;
  signal?: AbortSignal;
  tool: {
    input: Record<string, unknown>;
    name: string;
  };
  workspace?: {
    name: string;
    repos: Array<{
      path: string;
      provider: string;
      repo: string;
    }>;
  };
}

export interface BeforeMcpToolHookContext extends PluginContext {
  agentName: string;
  threadLink?: { url: string };
  resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
  tool: {
    arguments: Record<string, unknown>;
    name: string;
  };
}

export interface AfterMcpToolHookContext extends PluginContext {
  threadId?: string;
  annotations?: PluginAnnotations;
  result: {
    content?: PluginMcpContent[] | undefined;
    structuredContent?: unknown;
  };
  tool: {
    arguments: Record<string, unknown>;
    name: string;
  };
}

export interface PluginToolExecuteOptions {
  /** @deprecated */
  experimental_context?: unknown;
  signal?: AbortSignal;
  toolCallId?: string;
}

export const pluginToolContinuationSchema = z
  .object({
    arguments: z.record(z.string(), z.unknown()),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const pluginToolReplySchema = z
  .object({
    text: z.string().min(1),
    url: z.string().url().optional(),
  })
  .strict();

export const pluginToolOutputSchema = z
  .object({
    objectAnnotations: z.array(annotatedObjectSchema).optional(),
    reply: pluginToolReplySchema.optional(),
    target: z.string().min(1).optional(),
    truncated: z.boolean().optional(),
    continuation: pluginToolContinuationSchema.optional(),
  })
  .passthrough();

export type PluginToolOutput = z.output<typeof pluginToolOutputSchema>;

export type PluginToolExecute<
  TInput = unknown,
  TOutput = unknown,
  TContext = ToolRegistrationHookContext,
> = {
  bivarianceHack(
    input: TInput,
    options: PluginToolExecuteOptions,
    ctx: TContext,
  ): Promise<TOutput> | TOutput;
}["bivarianceHack"];

export interface ToolAnnotations {
  [key: string]: unknown;
  destructiveHint?: boolean | undefined;
  idempotentHint?: boolean | undefined;
  openWorldHint?: boolean | undefined;
  readOnlyHint?: boolean | undefined;
  title?: string | undefined;
}

export const REQUIRED_TOOL_ANNOTATION_KEYS = [
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
  "readOnlyHint",
] as const;

export type RequiredToolAnnotationKey =
  (typeof REQUIRED_TOOL_ANNOTATION_KEYS)[number];

export function missingToolAnnotationKeys(
  annotations: ToolAnnotations | undefined,
): RequiredToolAnnotationKey[] {
  return REQUIRED_TOOL_ANNOTATION_KEYS.filter(
    (key) => typeof annotations?.[key] !== "boolean",
  );
}

export type Audience = "internal" | "world";

export interface GuardianContext {
  cache: PluginCache;
  egress: PluginEgress;
  codeChanges: Pick<PluginCodeChanges, "list">;
  threadIds(): Promise<string[]>;
}

export interface GuardianResult {
  target: string;
  audience: Audience;
  decision?: "allow" | "ask" | "deny";
  reason?: string;
}

export type ToolExposure =
  | "direct"
  | "deferred"
  | "modelOnly"
  | "codemode"
  | "hidden";

export interface PluginToolDefinition<
  TInput = unknown,
  TOutput = unknown,
  TExecuteOutput = TOutput,
  TContext = ToolRegistrationHookContext,
> {
  annotations?: ToolAnnotations;
  /** This tool needs a Sandbox even when it only reads the provider. */
  requiresSandbox?: true;
  /**
   * Only core registrations may set it: `approve` runs the tool with no
   * Guardian review, for a core tool whose effects stay in the current
   * Thread. Every app plugin tool is reviewed (`review-by-default`).
   */
  approvalMode?: "approve";
  description: string;
  executionMode?: unknown;
  exposure?: ToolExposure | undefined;
  guardian?(input: TInput, ctx: GuardianContext): Promise<GuardianResult>;
  describeProposal?(input: TInput): string;
  inputSchema: unknown;
  outputSchema?: unknown;
  privateTraceResult?(result: TOutput): unknown;
  prepareArguments?: (args: unknown) => TInput;
  /** @deprecated */
  promptGuidelines?: string[];
  /** @deprecated */
  promptSnippet?: string;
  execute?: PluginToolExecute<TInput, TExecuteOutput, TContext>;
}

type ZodPluginToolDefinition<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends
    | z.input<TOutputSchema>
    | PluginToolOutputEnvelope<z.input<TOutputSchema>>,
  TContext,
> = Omit<
  PluginToolDefinition<z.output<TInputSchema>, z.output<TOutputSchema>>,
  "inputSchema" | "outputSchema" | "prepareArguments" | "execute"
> & {
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
  prepareArguments?: (args: unknown) => z.input<TInputSchema>;
  execute?: (
    input: z.output<TInputSchema>,
    options: PluginToolExecuteOptions,
    ctx: TContext,
  ) => Promise<TExecuteResult> | TExecuteResult;
};

type ParsedPluginToolExecuteResult<TOutputSchema extends ZodTypeAny, TResult> =
  TResult extends PluginToolOutputEnvelope<unknown>
    ? PluginToolOutputEnvelope<z.output<TOutputSchema>>
    : z.output<TOutputSchema>;

function isPluginToolOutputEnvelope(
  value: unknown,
): value is PluginToolOutputEnvelope<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray((value as { content?: unknown }).content) &&
    "details" in value
  );
}

function formatZodPath(path: readonly PropertyKey[]): string {
  return path.length > 0 ? path.map(String).join(".") : "root";
}

function formatPluginToolInputError(error: z.ZodError): string {
  const details = error.issues
    .slice(0, 5)
    .map((issue) => `${formatZodPath(issue.path)}: ${issue.message}`)
    .join("; ");
  return `Invalid tool arguments: ${details || "input did not match schema"}`;
}

function parsePluginToolInput<TInputSchema extends ZodTypeAny>(
  schema: TInputSchema,
  args: unknown,
): z.output<TInputSchema> {
  const result = schema.safeParse(args);
  if (!result.success) {
    throw new PluginToolInputError(formatPluginToolInputError(result.error), {
      cause: result.error,
    });
  }
  return result.data;
}

function createZodTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends
    | z.input<TOutputSchema>
    | PluginToolOutputEnvelope<z.input<TOutputSchema>>,
  TContext,
>(
  definition: ZodPluginToolDefinition<
    TInputSchema,
    TOutputSchema,
    TExecuteResult,
    TContext
  >,
  helperName: "definePluginTool" | "zodTool",
): PluginToolDefinition<
  z.output<TInputSchema>,
  z.output<TOutputSchema>,
  ParsedPluginToolExecuteResult<TOutputSchema, TExecuteResult>,
  TContext
> {
  const { inputSchema, outputSchema, prepareArguments, execute, ...tool } =
    definition;
  let modelInputSchema: unknown;
  let modelOutputSchema: unknown;
  try {
    modelInputSchema = z.toJSONSchema(inputSchema);
  } catch (error) {
    throw new TypeError(
      `${helperName}() inputSchema must be representable as JSON Schema.`,
      { cause: error },
    );
  }
  try {
    modelOutputSchema = z.toJSONSchema(outputSchema);
  } catch (error) {
    throw new TypeError(
      `${helperName}() outputSchema must be representable as JSON Schema.`,
      { cause: error },
    );
  }
  return {
    ...tool,
    inputSchema: modelInputSchema,
    outputSchema: modelOutputSchema,
    prepareArguments(args) {
      return parsePluginToolInput(
        inputSchema,
        prepareArguments ? prepareArguments(args) : args,
      );
    },
    ...(execute
      ? {
          async execute(input, options, ctx) {
            const result = await execute(input, options, ctx);
            if (isPluginToolOutputEnvelope(result)) {
              return {
                content: z.array(pluginToolContentSchema).parse(result.content),
                details: outputSchema.parse(result.details),
              };
            }
            return outputSchema.parse(result);
          },
        }
      : undefined),
  } as PluginToolDefinition<
    z.output<TInputSchema>,
    z.output<TOutputSchema>,
    ParsedPluginToolExecuteResult<TOutputSchema, TExecuteResult>,
    TContext
  >;
}

export function withToolContext<TContext>(
  tools: Record<
    string,
    PluginToolDefinition<unknown, unknown, unknown, TContext>
  >,
  toContext: (ctx: ToolRegistrationHookContext) => TContext,
): Record<string, PluginToolDefinition> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, { execute, ...tool }]) => [
      name,
      {
        ...tool,
        ...(execute
          ? {
              execute: async (input, options, ctx) =>
                await execute(input, options, toContext(ctx)),
            }
          : undefined),
      } satisfies PluginToolDefinition,
    ]),
  );
}

export function zodTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends
    | z.input<TOutputSchema>
    | PluginToolOutputEnvelope<z.input<TOutputSchema>>,
  TContext = ToolRegistrationHookContext,
>(
  definition: ZodPluginToolDefinition<
    TInputSchema,
    TOutputSchema,
    TExecuteResult,
    TContext
  >,
): PluginToolDefinition<
  z.output<TInputSchema>,
  z.output<TOutputSchema>,
  ParsedPluginToolExecuteResult<TOutputSchema, TExecuteResult>,
  TContext
> {
  return createZodTool(definition, "zodTool");
}

export function definePluginTool<
  TInputSchema extends ZodTypeAny,
  TOutputSchema extends ZodTypeAny,
  TExecuteResult extends
    | z.input<TOutputSchema>
    | PluginToolOutputEnvelope<z.input<TOutputSchema>>,
  TContext = ToolRegistrationHookContext,
>(
  definition: ZodPluginToolDefinition<
    TInputSchema,
    TOutputSchema,
    TExecuteResult,
    TContext
  >,
): PluginToolDefinition<
  z.output<TInputSchema>,
  z.output<TOutputSchema>,
  ParsedPluginToolExecuteResult<TOutputSchema, TExecuteResult>,
  TContext
> {
  return createZodTool(definition, "definePluginTool");
}

export interface SlackToolRegistrationHookContext {
  channelCapabilities: {
    canAddReactions: boolean;
    canCreateCanvas: boolean;
    canPostToChannel: boolean;
  };
  credentialSubject?: Extract<
    PluginCredentialSubject,
    { allowedWhen: "private-direct-conversation" }
  >;
}

export interface PluginEventToolContext {
  canSubscribe: boolean;
  subscribe(input: {
    events: string[];
    intent: string;
    resource: SubscribableResource;
    guidance?: Partial<Record<string, string>>;
    match?: EventMatch;
    quietEvents?: string[];
  }): Promise<WatchResult>;
}

export interface PluginWorkspaceToolContext {
  active(): Promise<{ name?: string } | undefined>;
  findByRepository(input: {
    provider: string;
    repo: string;
  }): Promise<string[]>;
}

export interface PluginThreadMatch {
  threadId: string;
  rootThreadId?: string;
  status: "working" | "needs_input" | "failed" | "stopped" | "idle" | "done";
  summary?: string;
  title?: string;
  updatedAt: string;
}

export interface PluginThreadToolContext {
  search(input: {
    limit?: number;
    subject: ObjectSubject;
    url?: string;
  }): Promise<PluginThreadMatch[]>;
  findRelated(input: {
    query: string;
    repository?: string;
  }): Promise<RelatedWorkThread[]>;
}

export type PluginWorkOwner =
  | {
      kind: "person";
      actor?: Exclude<Actor, { platform: "system" }>;
      identity?: Identity;
      user?: User;
    }
  | {
      kind: "system";
      name: string;
      id: string;
      runId?: string;
      url?: string;
    };

export type PluginLinkedHandleLookup =
  | { status: "found"; handle: string }
  | { status: "ambiguous" | "not_found" | "unlinked" };

interface BaseToolRegistrationHookContext extends PluginContext {
  threadId?: string;
  annotations?: PluginAnnotations;
  threads?: PluginThreadToolContext;
  resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
  codeChanges: PluginCodeChanges;
  threadLink?: { url: string };
  publicImages?: PluginPublicImages;
  decider: PluginDecider;
  embedder: PluginEmbedder;
  egress: PluginEgress;
  mcp?: PluginMcp;
  model: PluginModel;
  events: PluginEventToolContext;
  sandbox: PluginSandbox;
  state: PluginState;
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
    resolveTimezone(): Promise<string>;
    replaceSlackMentions<T>(value: T, provider: string): Promise<T>;
    findLinkedHandle(
      query: string,
      provider: string,
    ): Promise<PluginLinkedHandleLookup>;
  };
  userText?: string;
  workspaces: PluginWorkspaceToolContext;
}

export type ToolRegistrationHookContext = BaseToolRegistrationHookContext &
  InvocationContext & {
    slack?: SlackToolRegistrationHookContext;
  };
