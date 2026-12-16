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

export type ToolsWake = {
  startSeq: number;
  history: readonly AgentHistoryEntry["message"][];
};

export type ToolDefinition<
  TArgs extends JsonObject = JsonObject,
  TDetails extends JsonValue = JsonValue,
> = Tool & {
  replay: "never" | "safe";
  sequential?: boolean;
  prepareArguments?(args: unknown): unknown;
  execute(
    args: TArgs,
    context: ToolExecutionContext,
  ): Promise<ToolResult<TDetails>>;
};

export type ToolExecutionContext = {
  callId: string;
  signal: AbortSignal;
  deadlineAtMs: number;
};

export type SilentEndContinuation = { reason: string; answers: string };

export type StepTools = {
  definitions: ToolDefinition[];
  client: ModelClient;
  hooks?: ToolExecutionHooks;
  /** A silent stop is valid even when the model gave no visible text. */
  acceptsEmptyStop?: boolean;
  /**
   * When the model stops with accepted text and no tool call. "continue"
   * commits the reply and runs another step, whose prompt must add a
   * message after it. "complete", or no hook, ends the Turn.
   */
  onTextStop?(
    reply: AssistantMessage,
    signal: AbortSignal,
  ): Promise<"complete" | "continue">;
  onSilentEnd(
    messages: Message[],
    signal: AbortSignal,
  ): Promise<SilentEndContinuation[]>;
  waitBeforeRequest(signal: AbortSignal): Promise<TurnWait | undefined>;
  afterReply(messages: Message[], signal: AbortSignal): Promise<UserMessage[]>;
  close(): void | Promise<void>;
};

export type ToolExecutionHooks = {
  beforeBatch?(
    calls: ToolCall[],
    signal: AbortSignal,
  ): Promise<Map<string, ToolResult>>;
  beforeCall?(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<BeforeCallResult | undefined>;
  afterCall?(input: AfterCallInput): Promise<ToolCallEnd>;
};

export type AfterCallInput = {
  call: ToolCall;
  result: ToolResult;
  signal: AbortSignal;
  returned: boolean;
  timedOut: boolean;
  rejected: boolean;
};

export type ToolCallEnd = {
  result: ToolResult;
  spanAttributes?: SpanAttributes;
};

export type BeforeCallResult = {
  result?: ToolResult;
  spanAttributes?: SpanAttributes;
};

export type ToolResult<TDetails extends JsonValue = JsonValue> = {
  content: (TextContent | ImageContent)[];
  details?: TDetails;
  isError?: boolean;
  endsTurn?: boolean;
  waits?: { reason: string; untilMs?: number };
  failsTurn?: { reason: string; failure: TurnFailure };
};
