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

/**
 * Decide what happens to one tool call in `beforeToolExecute`.
 *
 * `redirect` and `deny` both stop the tool before it runs. Neither ends the
 * turn: the agent gets the message as the tool result.
 */
export interface PluginDecision {
  /**
   * Block the call as a policy refusal. The agent is told not to retry or
   * reach the same result another way, and to explain the block.
   */
  deny(reason: string): void;
  /**
   * Block the call because a different path is correct, such as another
   * tool. The message tells the agent what to do instead. `reason` is a
   * stable snake_case code for telemetry, such as `github_clone_in_bash`. It
   * must hold no input or message text.
   */
  redirect(message: string, options?: { reason?: string }): void;
  replaceInput(input: Record<string, unknown>): void;
}

/**
 * Decide what the agent reads after one tool call in `afterToolExecute`.
 *
 * The tool already ran, so neither choice undoes its effects.
 */
export interface PluginToolResultDecision {
  /**
   * Reject the result as a policy refusal. The agent gets the reason instead
   * of the result, and is told not to retry. Undo the tool's effects first
   * when they must not stay.
   */
  deny(reason: string): void;
  /**
   * Add guidance after the result, such as a problem to fix in the change
   * that the tool made. The agent reads the result and the guidance.
   */
  nudge(message: string): void;
}

/** Thrown when a plugin tool rejects invalid model or user input. */
export class PluginToolInputError extends Error {
  /**
   * Stable snake_case code for telemetry, such as `workspace_required`. It
   * must hold no input or message text.
   */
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
  /**
   * Stream one file into the sandbox, so the host holds no whole file, such
   * as a download. `bytes` is the exact length of `content`; any other
   * length fails the write. The file at `path` changes only when the whole
   * stream lands.
   */
  writeFileStream(input: {
    bytes: number;
    content: ReadableStream<Uint8Array>;
    path: string;
  }): Promise<void>;
}

export interface PluginEgress {
  /**
   * Fetch a provider URL with host-owned credentials.
   *
   * The runtime selects and injects credentials for `provider`; plugin code
   * owns the request shape and response handling. `operation` names the
   * provider action for grant selection and diagnostics.
   */
  fetch(input: {
    operation: string;
    provider: string;
    request: Request;
  }): Promise<Response>;
}

/** Public images that a plugin tool publishes for the Thread. */
export interface PluginPublicImages {
  /**
   * Publish image bytes at a public HTTPS URL that anyone with the URL can
   * open. With `expiresInMs`, the URL stops serving after that long. PNG,
   * JPEG, GIF, or WebP up to 10 MB; other input throws a tool input error.
   */
  publishImage(input: { body: Uint8Array; expiresInMs?: number }): Promise<{
    url: string;
    /** ISO time when the URL stops serving. Absent when it does not expire. */
    expiresAt?: string;
  }>;
  /** Stop serving an image that this Thread published, by its URL. */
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

/** Model-visible content returned by a plugin tool. */
export type PluginToolContent = z.output<typeof pluginToolContentSchema>;

/** Pi-native projection with model-facing content and canonical runtime details. */
export interface PluginToolOutputEnvelope<TDetails = unknown> {
  content: PluginToolContent[];
  details: TDetails;
}

export type PluginMcpContent = PluginToolContent;

/** Successful raw provider result returned to a plugin-owned wrapper tool. */
export type PluginMcpToolSuccess = {
  content: PluginMcpContent[];
  status: "success";
  structuredContent?: unknown;
};

/** Handled provider authorization pause with no provider result to consume. */
export type PluginMcpAuthorizationPending = {
  status: "authorization_pending";
};

/** Definitive provider rejection; transport and session failures still throw. */
export type PluginMcpToolError = {
  message: string;
  status: "error";
};

export type PluginMcpToolResult =
  | PluginMcpAuthorizationPending
  | PluginMcpToolError
  | PluginMcpToolSuccess;

/** Access to this plugin's hosted MCP provider without exposing credentials. */
export interface PluginMcp {
  /**
   * Call a provider tool declared in `wrappedTools`.
   *
   * The host activates the provider when needed. Successful calls return the
   * provider's original content, provider rejections return an error result,
   * and authorization pauses return no tool content. Transport failures throw.
   */
  callTool(input: {
    arguments?: Record<string, unknown>;
    name: string;
    toolCallId?: string;
  }): Promise<PluginMcpToolResult>;
  /**
   * Activate the provider before wrapper-owned state changes.
   *
   * Ordinary wrappers can call `callTool` directly. Durable mutation wrappers
   * may prepare first so an initial authorization pause happens before they
   * record pending work.
   */
  prepare(): Promise<"authorization_pending" | "ready">;
}

/** The result of one tool call as the viewer, or `not_connected`. */
export type PluginViewerMcpToolResult =
  | PluginMcpToolError
  | PluginMcpToolSuccess
  | { status: "not_connected" };

/**
 * Read-only access to this plugin's hosted MCP provider as the viewer, for
 * link cards and their images.
 */
export interface PluginViewerMcp {
  /**
   * Call one tool of this plugin's `viewerTools` that the provider marks
   * read-only, with only the viewer's own stored login. It never asks the
   * viewer to sign in: a viewer without a usable login gets
   * `not_connected`. Provider rejections return an error result. Transport
   * failures throw.
   */
  callTool(input: {
    arguments?: Record<string, unknown>;
    name: string;
  }): Promise<PluginViewerMcpToolResult>;
}

/** Complete Workspace repository preparation after credential egress is removed. */
export type WorkspaceFinalize = () => Promise<void> | void;

/**
 * Provider-owned, repeatable repository preparation for a Workspace Sandbox.
 * Implementations should refresh complete checkouts and replace missing or
 * partial ones.
 */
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

/**
 * Context for the env of each command that Junior runs in the Sandbox for
 * the Actor: `bash`, and core tool steps such as an artifact's commit.
 * Setup commands, such as Workspace scripts, never get it.
 */
export interface CommandEnvHookContext extends PluginContext {
  env: PluginEnv;
  /** Same directory as `PluginSandbox.juniorRoot` from `sandboxPrepare`. */
  juniorRoot: string;
  actor?: Actor | undefined;
  /** Everyone who gave the run instructions so far. */
  actors?: Actor[];
  /** Resolve the current actor's stored identity and linked user. */
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
}

export interface BeforeToolExecuteHookContext extends PluginContext {
  decision: PluginDecision;
  env: PluginEnv;
  /** Same directory as `PluginSandbox.juniorRoot` from `sandboxPrepare`. */
  juniorRoot: string;
  actor?: Actor | undefined;
  /** All actors who contributed instructions to the run so far; see `multi-actor-runs.md`. */
  actors?: Actor[];
  tool: {
    input: Record<string, unknown>;
    name: string;
  };
  /**
   * Resolve the current actor's stored identity and linked user.
   * Same contract as tool registration; used for commit attribution.
   */
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
  /** Same Workspace reads as tool execution, such as to name a redirect. */
  workspaces: PluginWorkspaceToolContext;
}

/**
 * Context for checks after a tool call finishes without an error.
 *
 * Runs for every tool, including sandbox tools and Code Mode script calls.
 * Return early for tools that the check does not cover: each check adds time
 * to every tool call.
 */
export interface AfterToolExecuteHookContext extends PluginContext {
  decision: PluginToolResultDecision;
  /** Decision model for one narrow choice, such as a classifier for a diff. */
  decider: PluginDecider;
  /** Structured model calls for judgments that need reasoning. */
  model: PluginModel;
  /** The Run's sandbox. A call acquires it when no tool has used it yet. */
  sandbox: PluginSandbox;
  signal?: AbortSignal;
  /** Tool input after `beforeToolExecute` changes, without hook env. */
  tool: {
    input: Record<string, unknown>;
    name: string;
  };
  /** Active Workspace, with each repository's checkout path in the sandbox. */
  workspace?: {
    name: string;
    repos: Array<{
      /** Checkout path relative to `sandbox.root`. */
      path: string;
      provider: string;
      repo: string;
    }>;
  };
}

/**
 * Context for changing one hosted MCP call of this plugin's provider just
 * before it runs. Action review already decided the call, so add only text
 * that plugin code writes from host facts, such as a requester footer.
 */
export interface BeforeMcpToolHookContext extends PluginContext {
  /** The configured name of the agent, such as `Junior`. */
  agentName: string;
  /** Dashboard link to this Thread, when the dashboard is enabled. */
  threadLink?: { url: string };
  /** Resolve whose work this Turn does, as in tool registration. */
  resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
  tool: {
    arguments: Record<string, unknown>;
    /** Provider-local MCP tool name, for example `save_issue`. */
    name: string;
  };
}

/**
 * Context for post-success MCP tool processing.
 *
 * Runs after a hosted MCP tool succeeds on the model-facing path. Use for
 * junior-owned side effects such as Thread annotations without replacing
 * the provider tool contract.
 */
export interface AfterMcpToolHookContext extends PluginContext {
  /**
   * Opaque Junior Thread identity for this turn.
   * Interactive Slack turns use `slack:{channelId}:{threadTs}`.
   */
  threadId?: string;
  annotations?: PluginAnnotations;
  result: {
    /** Provider content before model-facing truncation. */
    content?: PluginMcpContent[] | undefined;
    structuredContent?: unknown;
  };
  tool: {
    arguments: Record<string, unknown>;
    /** Provider-local MCP tool name, for example `save_issue`. */
    name: string;
  };
}

export interface PluginToolExecuteOptions {
  /**
   * @deprecated Internal compatibility escape hatch for legacy tool bridges.
   * Plugin tools should use typed input fields and runtime hook context instead.
   */
  experimental_context?: unknown;
  /** Abort when the owning agent tool call is cancelled or times out. */
  signal?: AbortSignal;
  /** Stable runtime tool-call id; durable create tools should derive idempotency keys from it. */
  toolCallId?: string;
}

export const pluginToolContinuationSchema = z
  .object({
    arguments: z.record(z.string(), z.unknown()),
    reason: z.string().min(1).optional(),
  })
  .strict();

/** Junior text that a plugin tool posted to its provider. */
export const pluginToolReplySchema = z
  .object({
    text: z.string().min(1),
    url: z.string().url().optional(),
  })
  .strict();

/** Shared optional fields for canonical plugin tool outputs. */
export const pluginToolOutputSchema = z
  .object({
    /**
     * Objects that the tool created or changed, to save as Annotations and
     * show with the next reply. Omit for silent updates. Read-only tools
     * (`readOnlyHint: true`) must omit it: core rejects the result.
     */
    objectAnnotations: z.array(annotatedObjectSchema).optional(),
    /**
     * Reply the tool posted for Junior, such as a pull request comment. Core
     * shows it in the transcript as a Junior reply with the plugin's mark,
     * and removes it from the model-facing result.
     */
    reply: pluginToolReplySchema.optional(),
    target: z.string().min(1).optional(),
    truncated: z.boolean().optional(),
    continuation: pluginToolContinuationSchema.optional(),
  })
  .passthrough();

export type PluginToolOutput = z.output<typeof pluginToolOutputSchema>;

/**
 * Run a plugin tool. The host passes the Turn context as `ctx` on each call,
 * so a tool definition never holds Turn state.
 */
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

/**
 * Reviewer signals describing a tool's side-effect behavior.
 *
 * These hints follow the MCP tool annotation contract. Guardian may use
 * them as signals, but they never grant authority or override deterministic
 * authorization.
 */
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

/** Return behavioral annotation keys that a tool did not declare. */
export function missingToolAnnotationKeys(
  annotations: ToolAnnotations | undefined,
): RequiredToolAnnotationKey[] {
  return REQUIRED_TOOL_ANNOTATION_KEYS.filter(
    (key) => typeof annotations?.[key] !== "boolean",
  );
}

/** Who can read a target. Core counts an unknown audience as `world`. */
export type Audience = "internal" | "world";

/**
 * What a plugin may read while Guardian reviews one call: its cache,
 * provider reads as Junior's own system account, and its code changes.
 * Reads only.
 */
export interface GuardianContext {
  cache: PluginCache;
  egress: PluginEgress;
  /** This plugin's code changes in Junior's records. */
  codeChanges: Pick<PluginCodeChanges, "list">;
  /** The Threads of the work that makes the call. */
  threadIds(): Promise<string[]>;
}

/** What a plugin tells Guardian about one call. */
export interface GuardianResult {
  /** What the call touches, such as `getsentry/junior#12`. */
  target: string;
  /** Who can read the target. */
  audience: Audience;
  /**
   * `deny` and `ask` always hold, and only the person's yes to the exact
   * action clears an ask. `allow` marks Junior's own work: it clears
   * Guardian's checks that nobody asked for the call and that it shows
   * internal detail. Every other check still applies.
   */
  decision?: "allow" | "ask" | "deny";
  /**
   * A short, stable label for why, such as `own-pr-text`. The decision
   * record keeps it. Core writes what people and Guardian read.
   */
  reason?: string;
}

/**
 * Control who may call a tool.
 *
 * | Exposure    | Model tool list | Tool catalog | Code Mode script |
 * | ----------- | --------------- | ------------ | ---------------- |
 * | `direct`    | yes             | yes          | yes              |
 * | `deferred`  | no              | yes          | yes              |
 * | `modelOnly` | yes             | no           | no               |
 * | `codemode`  | no              | no           | yes              |
 * | `hidden`    | no              | no           | no               |
 *
 * The tool catalog is `searchTools` and `executeTool`. Use `modelOnly` for
 * tools that control the agent loop or dispatch other tools.
 */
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
  /**
   * Only core registrations may set it: `approve` runs the tool with no
   * Guardian review, for a core tool whose effects stay in the current
   * Thread. Every app plugin tool is reviewed (`review-by-default`).
   */
  approvalMode?: "approve";
  description: string;
  executionMode?: unknown;
  /** Override the host's default tool exposure. */
  exposure?: ToolExposure | undefined;
  /**
   * What one call touches and who can read it, from parsed input and stored
   * records, never from what tool input or a tool result claims. It must not
   * write anything. Without it, the target counts as `world`.
   */
  guardian?(input: TInput, ctx: GuardianContext): Promise<GuardianResult>;
  /** One line about the call, for Guardian when `guardian` gives no summary. */
  describeProposal?(input: TInput): string;
  inputSchema: unknown;
  outputSchema?: unknown;
  /**
   * Select result fields that are safe to retain in private traces.
   * Returning `undefined` suppresses private result capture.
   */
  privateTraceResult?(result: TOutput): unknown;
  prepareArguments?: (args: unknown) => TInput;
  /**
   * @deprecated Put tool-selection and usage guidance directly in `description`
   * and parameter descriptions. Retained for compatibility; may be removed in a
   * future major version.
   */
  promptGuidelines?: string[];
  /**
   * @deprecated Put tool-selection and usage guidance directly in `description`
   * and parameter descriptions. Retained for compatibility; may be removed in a
   * future major version.
   */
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

/**
 * Run tools that take a plugin-built context, such as deployment config plus
 * the Turn capabilities that they use. `toContext` runs on each call.
 */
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

/** Define a plugin tool with Zod input parsing and validated structured results. */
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

/** Define a plugin tool with Zod input parsing and the structured result contract. */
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
  /**
   * What Slack tools can do in the Thread Location.
   * Computed from Location, not from Source or Destination.
   */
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
  /** Whether this invocation can create a working watch. */
  canSubscribe: boolean;
  /** Create a temporary watch for the current Thread. */
  subscribe(input: {
    events: string[];
    intent: string;
    resource: SubscribableResource;
    /**
     * Guidance for this Watch only, by event type. Core adds it after the
     * resource type guidance when a matching Event arrives.
     */
    guidance?: Partial<Record<string, string>>;
    /**
     * Exact values on Event data, by the keys that the resource type's
     * match fields declare, such as `{ isDraft: true }`. The Watch drops
     * Events that do not match. Use it for a Watch that applies only while
     * the resource is in one state.
     */
    match?: EventMatch;
    /**
     * Event types, from `events`, that this Watch delivers quietly: core
     * saves each one as a Thread note and starts no Turn. Use it for
     * outcomes that a later Turn must know but that need no action. A child
     * agent's Watch starts a Turn for them, so its parent hears.
     */
    quietEvents?: string[];
  }): Promise<WatchResult>;
}

export interface PluginWorkspaceToolContext {
  /**
   * Workspace that the current Sandbox started from. Returns undefined for
   * the default Sandbox. `name` is missing when the recipe no longer exists.
   */
  active(): Promise<{ name?: string } | undefined>;
  /** Find named Workspaces that include one provider repository. */
  findByRepository(input: {
    provider: string;
    repo: string;
  }): Promise<string[]>;
}

/** One Thread that the current Thread may find. */
export interface PluginThreadMatch {
  threadId: string;
  /** Root of a child agent. Missing for a root Thread. */
  rootThreadId?: string;
  /** Its Thread status. See `design/thread-status.md`. */
  status: "working" | "needs_input" | "failed" | "stopped" | "idle" | "done";
  /** Thread summary, when it has one. */
  summary?: string;
  title?: string;
  /** ISO time of the latest activity. */
  updatedAt: string;
}

export interface PluginThreadToolContext {
  /**
   * Find other Threads that have an Annotation of one object of this
   * plugin, by its subject, so a renamed object still matches. A root does
   * not match for the Annotation of its child agent. Core applies the
   * Thread access rules, and leaves out archived Threads and
   * the current tree. Working Threads (pending, running, paused)
   * first, then newest activity.
   */
  search(input: {
    limit?: number;
    subject: ObjectSubject;
    /** The object's link, to also match a card saved without its subject. */
    url?: string;
  }): Promise<PluginThreadMatch[]>;
  /**
   * Find the related work for `query`, in the shape that a person's first
   * request gets: at most three open Threads, best match first. With
   * `repository`, only their code changes there. Core applies the access
   * rules and leaves out the current tree. None when search models fail.
   */
  findRelated(input: {
    query: string;
    repository?: string;
  }): Promise<RelatedWorkThread[]>;
}

/**
 * Whose work a Turn does. A person, with their stored Identity and User when
 * Junior has them, or the system record that started the work, such as an
 * Automation run.
 */
export type PluginWorkOwner =
  | {
      kind: "person";
      /** The Turn Actor, when the person runs the Turn themselves. */
      actor?: Exclude<Actor, { platform: "system" }>;
      identity?: Identity;
      user?: User;
    }
  | {
      kind: "system";
      /** What started the work, such as `automation`. */
      name: string;
      id: string;
      runId?: string;
      /** Host-owned dashboard link to the record. */
      url?: string;
    };

/**
 * Result of `users.findLinkedHandle`. `unlinked` means one person matched
 * but has no linked account at the provider.
 */
export type PluginLinkedHandleLookup =
  | { status: "found"; handle: string }
  | { status: "ambiguous" | "not_found" | "unlinked" };

interface BaseToolRegistrationHookContext extends PluginContext {
  /**
   * Opaque Junior Thread identity for this turn.
   * Interactive Slack turns use `slack:{channelId}:{threadTs}`.
   * Scheduled/web turns use an internal id such as `agent-dispatch:{id}`.
   * Do not parse as Slack unless the value starts with `slack:`.
   */
  threadId?: string;
  annotations?: PluginAnnotations;
  /** Other Threads. Set only when the turn has a `threadId`. */
  threads?: PluginThreadToolContext;
  /**
   * Resolve whose work this Turn does: the person who runs it, else the
   * person who started its root Thread, else the system record that
   * started the root. Returns nothing when nobody did.
   */
  resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
  /** The plugin's code changes in Junior's code records. */
  codeChanges: PluginCodeChanges;
  /** Host-owned dashboard link to this Thread, when the dashboard is enabled. */
  threadLink?: { url: string };
  /** Absent when the install has no attachment storage or public base URL. */
  publicImages?: PluginPublicImages;
  /** Decision model for narrow choices, such as checks on text a tool writes. */
  decider: PluginDecider;
  embedder: PluginEmbedder;
  egress: PluginEgress;
  mcp?: PluginMcp;
  model: PluginModel;
  events: PluginEventToolContext;
  /** Sandbox filesystem and command capability for plugin-owned workspace tools. */
  sandbox: PluginSandbox;
  state: PluginState;
  users: {
    /** Resolve the current actor's stored identity and linked user. */
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
    /**
     * Resolve the current actor's IANA timezone. Uses their profile when
     * Junior knows it, else the install default. Always returns a timezone.
     */
    resolveTimezone(): Promise<string>;
    /**
     * Rewrite Slack mention syntax in every string of `value`, such as a tool
     * input that goes to `provider`. A Slack user becomes `@handle` of their
     * linked `provider` account, or else their name. Markdown code stays as
     * written. Call it before you send model text out.
     */
    replaceSlackMentions<T>(value: T, provider: string): Promise<T>;
    /**
     * Find the one person that `query` names, such as an email, a Slack
     * mention, or a name, and return the handle of their linked `provider`
     * account. Only accounts that people linked count, so the handle is
     * verified.
     */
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
    /** Slack tool details when the Thread has a Slack Location. */
    slack?: SlackToolRegistrationHookContext;
  };
