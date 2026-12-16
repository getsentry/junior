import { findTag, renderInlineTag } from "@sentry/junior-plugin-api";
import {
  type Agent,
  DEFAULT_AGENT_IDENTITY,
} from "@earendil-works/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type SimpleStreamOptions,
  getInitialSystemMessage,
  getSystemMessageText,
  mergeClientIdentity,
} from "@earendil-works/pi-ai";
import { logWarn } from "@/chat/logging";
import type { AgentRequestStreamFn } from "@/chat/pi/agent-history";
import type { PiMessage } from "@/core/model/pi-messages";
import { createProviderError } from "@/chat/services/provider-error";
import { agentTurnCostUsd, extractGenAiUsageSummary } from "@/usage";
import { foldLeadingSystemMessages } from "@/core/prompt/system-messages";

export const CONTEXT_COMPACTION_PROMPT_NAME = "junior.context_compaction";

const SUMMARY_MAX_TOKENS = 8_000;

const SUMMARY_TAG = "summary";
const SUMMARY_TAGS = renderInlineTag(SUMMARY_TAG, "");

const SUMMARY_INSTRUCTION = `Stop work on the task now. Do not call tools. Write a summary of the conversation so far. The summary replaces the earlier history, and you will continue the work from the summary alone.

Return only the summary inside ${SUMMARY_TAGS} tags. Use these sections in this order. Write each item as one short line that starts with "- ". Write "- None" for an empty section.

## Goal
## Constraints & preferences
## Progress
### Done
### In progress
### Blocked
## Key decisions
## Open asks
User requests that are not complete yet, quoted in the user's exact words.
## References
Exact file paths, IDs, URLs, commands, and error text that the work needs. At most 20 items.
## Next steps

Rules:
- Keep the summary under 1,000 words.
- Leave out the system prompt, AGENTS.md instructions, tool descriptions, and environment details. They are added again.
- Do not mention this request or the summary itself.
- If the history contains an earlier summary, update it. Keep the items that are still true, move finished work to Done, and remove stale items. When the earlier summary and newer history disagree, use the newer history.`;

const SUMMARY_NUDGE = `Do not call tools. Keep the summary short. Return only the summary inside ${SUMMARY_TAGS} tags.`;

export interface AgentModelRequest {
  model: Model<Api>;
  context: Context;
  options: SimpleStreamOptions;
}

type SummaryFailure =
  | "empty"
  | "max_tokens"
  | "missing_summary"
  | "request_failed"
  | "tool_call";

export interface ContextSummary {
  summary: string;
  costUsd?: number;
}

export class ContextSummaryError extends Error {
  readonly failure: SummaryFailure;
  readonly costUsd?: number;

  constructor(
    failure: SummaryFailure,
    costUsd?: number,
    options?: { cause: unknown },
  ) {
    super(`Context summary failed: ${failure}`, options);
    this.failure = failure;
    this.name = "ContextSummaryError";
    if (costUsd !== undefined) this.costUsd = costUsd;
  }
}

export async function buildAgentModelRequest(
  agent: Agent,
  messages: PiMessage[],
  signal?: AbortSignal,
): Promise<AgentModelRequest> {
  const { model, thinkingLevel, tools } = agent.state;
  const leading = getInitialSystemMessage(agent.state.messages);
  const transformed = agent.transformContext
    ? await agent.transformContext(messages, signal)
    : messages;
  return {
    // oxlint-disable-next-line typescript/no-unsafe-assignment
    model,
    context: {
      ...foldLeadingSystemMessages(
        leading ? getSystemMessageText(leading) : "",
        await agent.convertToLlm(transformed),
      ),
      tools,
    },
    options: {
      reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
      sessionId: agent.sessionId,
      onPayload: agent.onPayload,
      onResponse: agent.onResponse,
      transport: agent.transport,
      thinkingBudgets: agent.thinkingBudgets,
      maxRetryDelayMs: agent.maxRetryDelayMs,
      apiKey: (await agent.getApiKey?.(model.provider)) || undefined,
      identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, agent.identity),
      signal,
    },
  };
}

function userText(text: string): Message {
  return {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  };
}

async function complete(
  request: AgentModelRequest,
  streamFn: AgentRequestStreamFn,
  appended: Message[],
  maxTokens: number,
): Promise<AssistantMessage> {
  const stream = await streamFn(
    request.model,
    {
      ...request.context,
      messages: [...request.context.messages, ...appended],
    },
    { ...request.options, maxTokens },
  );
  const message = await stream.result();
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    throw createProviderError(message.errorMessage ?? message.stopReason, {
      modelId: request.model.id,
    });
  }
  return message;
}

function readSummary(
  message: AssistantMessage,
): { summary: string } | { failure: SummaryFailure } {
  if (message.content.some((part) => part.type === "toolCall")) {
    return { failure: "tool_call" };
  }
  if (message.stopReason === "length") {
    return { failure: "max_tokens" };
  }
  const text = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();
  if (!text) {
    return { failure: "empty" };
  }
  const summary = findTag(text, SUMMARY_TAG)?.body.trim();
  return summary ? { summary } : { failure: "missing_summary" };
}

export type SummarySend = (
  appended: Message[],
  maxTokens: number,
) => Promise<AssistantMessage>;

export async function requestContextSummary(
  request: AgentModelRequest,
  streamFn: AgentRequestStreamFn,
): Promise<ContextSummary> {
  return await summarizeContext((appended, maxTokens) =>
    complete(request, streamFn, appended, maxTokens),
  );
}

export async function summarizeContext(
  send: SummarySend,
): Promise<ContextSummary> {
  const instruction = userText(SUMMARY_INSTRUCTION);
  const firstMessage = await send([instruction], SUMMARY_MAX_TOKENS);
  const first = readSummary(firstMessage);
  if ("summary" in first) {
    return withCost(first.summary, firstMessage);
  }
  logWarn("context_compaction.summary.nudged", {
    "app.compaction.summary_failure": first.failure,
  });
  let secondMessage: AssistantMessage;
  try {
    secondMessage = await send(
      [instruction, userText(SUMMARY_NUDGE)],
      SUMMARY_MAX_TOKENS,
    );
  } catch (error) {
    throw new ContextSummaryError(
      "request_failed",
      summaryCostUsd(firstMessage),
      { cause: error },
    );
  }
  const second = readSummary(secondMessage);
  if ("summary" in second) {
    return withCost(second.summary, firstMessage, secondMessage);
  }
  throw new ContextSummaryError(
    second.failure,
    summaryCostUsd(firstMessage, secondMessage),
  );
}

function summaryCostUsd(...messages: AssistantMessage[]): number | undefined {
  return agentTurnCostUsd(extractGenAiUsageSummary(...messages));
}

function withCost(
  summary: string,
  ...messages: AssistantMessage[]
): ContextSummary {
  const costUsd = summaryCostUsd(...messages);
  return costUsd === undefined ? { summary } : { summary, costUsd };
}
