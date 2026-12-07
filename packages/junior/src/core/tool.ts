import type {
  AssistantMessage,
  ImageContent,
  JsonObject,
  JsonValue,
  Message,
  TextContent,
  Tool,
  ToolCall,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { AgentHistoryEntry } from "@/core/history/read";
import type { ModelClient } from "@/core/model/client";
import type { SpanAttributes } from "@/core/telemetry";
import type { TurnFailure } from "@/core/turn/state";
import type { TurnWait } from "@/core/turn/step";

/** A step's wake, with the agent history that its model request reads. */
export type ToolsWake = {
  startSeq: number;
  history: readonly AgentHistoryEntry["message"][];
};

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
   * When a model message calls any `sequential` tool, core runs every call
   * of that message one at a time, in order. Each call, with its hooks,
   * ends before the next starts.
   */
  sequential?: boolean;
  /**
   * Turns the model's arguments into the ones that `parameters` checks, as a
   * Pi tool's `prepareArguments`. A throw fails the call with its message,
   * and the call does not run.
   */
  prepareArguments?(args: unknown): unknown;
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
 * One more step after a silent end. `answers` is the host's key for what it
 * answers, such as an ask, and `reason` says why. Core stores both.
 */
export type SilentEndContinuation = { reason: string; answers: string };

/**
 * The tools of one step, which the host builds for the claimed Turn. Core
 * calls `close` when the step ends, so the host can let go of what the tools
 * hold, such as a sandbox handle.
 */
export type StepTools = {
  definitions: ToolDefinition[];
  /**
   * Makes the step's model request. The host gives its default client, or
   * one that wraps it, such as to record the request for cache warming.
   */
  client: ModelClient;
  /** Host code that core runs around the step's tool calls. */
  hooks?: ToolExecutionHooks;
  /**
   * When the model stops with visible text and no tool call. "continue"
   * commits the reply and runs another step, whose prompt must add a
   * message after it. "complete", or no hook, ends the Turn.
   */
  onTextStop?(
    reply: AssistantMessage,
    signal: AbortSignal,
  ): Promise<"complete" | "continue">;
  /**
   * When the Turn would end with nothing anyone sees: an empty reply, or a
   * tool batch that ends it, the continuations in order. The first whose key
   * no continuation in the Turn answered runs one more step, with the empty
   * reply dropped. When none is left, the Turn ends as it would.
   */
  onSilentEnd(
    messages: Message[],
    signal: AbortSignal,
  ): Promise<SilentEndContinuation[]>;
  /**
   * Before the step's model request: a wait that the Turn needs first, such
   * as a sign-in that the step's tools need, or undefined. On a wait, the
   * step reads no input and saves nothing.
   */
  waitBeforeRequest(signal: AbortSignal): Promise<TurnWait | undefined>;
  /**
   * After each model reply: a text reply, or the tool batch of a reply with
   * tool calls. Gets the messages so far, and gives host messages that the
   * step commits after them. A tool batch that the deadline cut off commits
   * without it, as on main.
   */
  afterReply(messages: Message[], signal: AbortSignal): Promise<UserMessage[]>;
  close(): void | Promise<void>;
};

/**
 * Core runs `beforeBatch` once, then for each call `beforeCall`, the call
 * and `afterCall`. A throw from any of them fails the step.
 */
export type ToolExecutionHooks = {
  /**
   * Once, before any call runs, with the calls that passed core's checks.
   * A result for a call id skips that call. For checks of the whole message.
   */
  beforeBatch?(
    calls: ToolCall[],
    signal: AbortSignal,
  ): Promise<Map<string, ToolResult>>;
  /**
   * Right before a call runs, in its `gen_ai.execute_tool` span. In a
   * sequential message, every earlier call and its `afterCall` have ended.
   * A `result` skips the call. In a concurrent message, a throw fails the
   * step after started calls ran.
   */
  beforeCall?(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<BeforeCallResult | undefined>;
  /** After each call, skipped ones included. */
  afterCall?(input: AfterCallInput): Promise<ToolCallEnd>;
};

/**
 * One call's end, as `afterCall` gets it. Every field is required, so a
 * wrapper that builds a new input cannot drop one.
 */
export type AfterCallInput = {
  call: ToolCall;
  result: ToolResult;
  signal: AbortSignal;
  /** The tool ran and returned `result`; it did not throw, time out or skip. */
  returned: boolean;
  /** The step's deadline cut the running call off, so `result` has no text. */
  timedOut: boolean;
  /**
   * Core's checks refused the call before `beforeCall`: no tool has its
   * name, or its arguments do not match the tool's schema.
   */
  rejected: boolean;
};

/** What `afterCall` gives for one call. */
export type ToolCallEnd = {
  /** Replaces the call's result. */
  result: ToolResult;
  /** Attributes that core sets on the call's `gen_ai.execute_tool` span. */
  spanAttributes?: SpanAttributes;
};

/** What `beforeCall` gives for one call. */
export type BeforeCallResult = {
  /** Skips the call; the model sees it instead. */
  result?: ToolResult;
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
   * host clears `reason` with `clearWait` or `untilMs` (epoch ms), if set,
   * passes. One result that waits is enough. Core only compares `reason`.
   */
  waits?: { reason: string; untilMs?: number };
  /**
   * The Turn fails after this batch, with its results committed, and stores
   * `failure`, with `reason` as its end reason. It wins over `waits`, and
   * the later calls of a sequential batch do not run.
   */
  failsTurn?: { reason: string; failure: TurnFailure };
};
