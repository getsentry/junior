import type {
  ImageContent,
  JsonObject,
  JsonValue,
  TextContent,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { SpanAttributes } from "@/core/telemetry";

/**
 * A tool: the declaration that the model sees, and the code that runs one
 * call. Only the pi-ai `Tool` fields go into the model request.
 */
export type ToolDefinition<
  TArgs extends JsonObject = JsonObject,
  TDetails extends JsonValue = JsonValue,
> = Tool & {
  /**
   * Whether a step that runs again may run this call again. A step runs again
   * when its earlier attempt did not commit, so a call may have run without a
   * saved result. `safe`: running it twice does no harm, such as a read.
   * `never`: it has a side effect, so the retry gives the model an error
   * result and does not run it.
   */
  replay: "never" | "safe";
  /**
   * Runs one call. `args` are already validated against `parameters`. A throw
   * becomes an error result that the model sees.
   */
  execute(
    args: TArgs,
    context: ToolExecutionContext,
  ): Promise<ToolResult<TDetails>>;
};

/** What a tool gets for one call. */
export type ToolExecutionContext = {
  /** The model's id for this call. */
  callId: string;
  signal: AbortSignal;
  /**
   * When the step stops waiting for the call, in epoch milliseconds. The
   * call then gets a timeout result, so a tool that waits should end first.
   */
  deadlineAtMs: number;
};

/**
 * The tools of one step, which the host builds for the claimed Turn. Core
 * calls `close` when the step ends, so the host can let go of what the tools
 * hold, such as a sandbox handle.
 */
export type StepTools = {
  definitions: ToolDefinition[];
  /** Host code that core runs around the step's tool calls. */
  hooks?: ToolExecutionHooks;
  close(): void;
};

/**
 * Core runs these in order: `beforeCall` per call, `beforeBatch` once, the
 * calls, then `afterCall` per call. A throw from any of them fails the step.
 */
export type ToolExecutionHooks = {
  /** Before a call runs. Return a result to skip the call; the model sees it instead. */
  beforeCall?(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<ToolResult | undefined>;
  /** Once, before any call runs, with the calls not yet skipped. */
  beforeBatch?(calls: ToolCall[], signal: AbortSignal): Promise<ToolBatchPlan>;
  /**
   * After each call, skipped ones included. `returned` says the tool ran and
   * returned `result`, rather than threw, timed out or was skipped.
   */
  afterCall?(
    call: ToolCall,
    result: ToolResult,
    signal: AbortSignal,
    returned: boolean,
  ): Promise<ToolCallEnd>;
};

/** What `beforeBatch` gives for the batch's calls, by call id. */
export type ToolBatchPlan = {
  /** A result for a call skips that call. */
  results?: Map<string, ToolResult>;
  /** Attributes that core sets on the call's `gen_ai.execute_tool` span. */
  spanAttributes?: Map<string, SpanAttributes>;
};

/** What `afterCall` gives for one call. */
export type ToolCallEnd = {
  /** Replaces the call's result. */
  result: ToolResult;
  /** Attributes that core sets on the call's `gen_ai.execute_tool` span. */
  spanAttributes?: SpanAttributes;
};

/** What one call returns. It becomes a pi-ai `ToolResultMessage`. */
export type ToolResult<TDetails extends JsonValue = JsonValue> = {
  /** What the model sees. */
  content: (TextContent | ImageContent)[];
  /** Data for the session record and UI. The model does not see it. */
  details?: TDetails;
  /** The call failed in a way the model should see and can react to. */
  isError?: boolean;
  /**
   * Hint that the Turn should end after the current tool batch, such as when
   * the user must sign in first. The Turn ends only when every result in the
   * batch sets this to true. Otherwise the Turn continues and the model sees
   * every result. Same rule as pi-agent-core's `terminate`.
   */
  endsTurn?: boolean;
  /**
   * The Turn waits after this batch, with its results committed, until the
   * host clears `reason` with `clearWait` or `untilMs` (epoch ms) passes.
   * One result that waits is enough. Core only compares `reason`.
   */
  waits?: { reason: string; untilMs: number };
};
