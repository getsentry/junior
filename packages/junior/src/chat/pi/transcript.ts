import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import { openingTag, stripTags } from "@sentry/junior-plugin-api";
import {
  hasCurrentInstruction,
  unwrapCurrentInstruction,
} from "@/chat/current-instruction";
import {
  isRuntimeInputText,
  readParentAgentTask,
  THREAD_CONTEXT_TAGS,
} from "@/chat/input-tags";
import type { PiMessage } from "@/core/model/pi-messages";
import { TURN_CONTEXT_TAG } from "@/chat/turn-context-tag";

const RUNTIME_TURN_CONTEXT_START = openingTag(TURN_CONTEXT_TAG);
const AGENTS_INSTRUCTIONS_START = "# AGENTS.md instructions";

export const RUNTIME_CONTEXT_TEXT_STARTS = [
  RUNTIME_TURN_CONTEXT_START,
  AGENTS_INSTRUCTIONS_START,
] as const;

type UserContentPart = Exclude<UserMessage["content"], string>[number];

function userMessageContent(message: PiMessage): UserContentPart[] | undefined {
  return message.role === "user" && Array.isArray(message.content)
    ? message.content
    : undefined;
}

function withUserContent(
  message: PiMessage,
  content: UserContentPart[],
): PiMessage {
  return message.role === "user" ? { ...message, content } : message;
}

function textPartValue(part: UserContentPart): string | undefined {
  return part.type === "text" && typeof part.text === "string"
    ? part.text
    : undefined;
}

function isRuntimeTurnContextPart(part: UserContentPart): boolean {
  const text = textPartValue(part);
  return (
    text !== undefined &&
    RUNTIME_CONTEXT_TEXT_STARTS.some((start) => text.startsWith(start))
  );
}

export function hasTurnInput(message: PiMessage): boolean {
  return (
    userMessageContent(message)?.some((part) => {
      const text = textPartValue(part);
      return (
        text !== undefined &&
        (hasCurrentInstruction(text) || isRuntimeInputText(text))
      );
    }) ?? false
  );
}

export function isStandaloneRuntimeContextMessage(
  messages: PiMessage[],
  index: number,
): boolean {
  const message = messages[index];
  const next = messages[index + 1];
  return Boolean(
    message &&
    next &&
    userMessageContent(message) &&
    userMessageContent(next) &&
    message.timestamp === next.timestamp &&
    !hasTurnInput(message) &&
    hasTurnInput(next),
  );
}

export function isAssistantMessage(value: unknown): value is AssistantMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    value.role === "assistant"
  );
}

export function isToolResultMessage(
  value: unknown,
): value is ToolResultMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    value.role === "toolResult"
  );
}

export function isToolResultError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    Boolean(result.isError)
  );
}

export function normalizeToolNameFromResult(
  result: unknown,
): string | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const toolName = "toolName" in result ? result.toolName : undefined;
  if (typeof toolName === "string" && toolName.length > 0) return toolName;
  const name = "name" in result ? result.name : undefined;
  if (typeof name === "string" && name.length > 0) return name;
  return undefined;
}

export function getPiMessageRole(value: unknown): string | undefined {
  return typeof value === "object" &&
    value !== null &&
    "role" in value &&
    typeof value.role === "string"
    ? value.role
    : undefined;
}

export function isContinuablePiBoundary(
  messages: readonly PiMessage[],
): boolean {
  let end = messages.length;
  while (end > 0 && getPiMessageRole(messages[end - 1]) === "system") {
    end -= 1;
  }
  const lastRole = getPiMessageRole(messages[end - 1]);
  return lastRole === "user" || lastRole === "toolResult";
}

export function extractAssistantText(message: AssistantMessage): string {
  return (message.content ?? [])
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("\n");
}

function isAgentsInstructionsMessage(value: unknown): boolean {
  if (
    getPiMessageRole(value) !== "user" ||
    typeof value !== "object" ||
    value === null ||
    !("content" in value)
  ) {
    return false;
  }
  const { content } = value;
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((part: UserContentPart) =>
      textPartValue(part)?.startsWith(AGENTS_INSTRUCTIONS_START),
    )
  );
}

export function getTerminalAssistantMessages(
  messages: readonly unknown[],
): AssistantMessage[] {
  let end = messages.length;
  while (end > 0 && isAgentsInstructionsMessage(messages[end - 1])) {
    end -= 1;
  }
  let start = end;
  while (start > 0 && isAssistantMessage(messages[start - 1])) {
    start -= 1;
  }
  return messages.slice(start, end).filter(isAssistantMessage);
}

export function trimTrailingAssistantMessages(
  messages: PiMessage[],
): PiMessage[] {
  let end = messages.length;
  while (end > 0 && getPiMessageRole(messages[end - 1]) === "assistant") {
    end -= 1;
  }
  return end === messages.length ? [...messages] : messages.slice(0, end);
}

export function hasRuntimeTurnContext(messages: PiMessage[]): boolean {
  return messages.some(
    (message, index) =>
      isStandaloneRuntimeContextMessage(messages, index) ||
      userMessageContent(message)?.some(isRuntimeTurnContextPart),
  );
}

export function retainRuntimeTurnContext(messages: PiMessage[]): PiMessage[] {
  return messages.flatMap((message, index) => {
    if (isStandaloneRuntimeContextMessage(messages, index)) {
      return [message];
    }
    const runtimeContent =
      userMessageContent(message)?.filter(isRuntimeTurnContextPart) ?? [];
    return runtimeContent.length > 0
      ? [withUserContent(message, runtimeContent)]
      : [];
  });
}

export function instructionTextForProjection(text: string): string {
  const withoutContext = stripTags(text, THREAD_CONTEXT_TAGS).trim();
  return unwrapCurrentInstruction(withoutContext) ?? withoutContext;
}

export function getUserMessageInstructionText(message: PiMessage): string {
  if (message.role !== "user") {
    return "";
  }
  const texts =
    typeof message.content === "string"
      ? [message.content]
      : message.content.flatMap((part) => textPartValue(part) ?? []);
  const inputs = texts.flatMap((text) => {
    const withoutContext = stripTags(text, THREAD_CONTEXT_TAGS).trim();
    if (isRuntimeInputText(withoutContext)) {
      return [readParentAgentTask(withoutContext) ?? withoutContext];
    }
    const instruction = unwrapCurrentInstruction(withoutContext);
    return instruction === undefined ? [] : [instruction.trim()];
  });
  if (inputs.length > 0) {
    return inputs.filter(Boolean).join("\n\n");
  }
  return instructionTextForProjection(texts.join("\n")).trim();
}

export function stripRuntimeTurnContext(messages: PiMessage[]): PiMessage[] {
  return messages.flatMap((message, index) => {
    if (isStandaloneRuntimeContextMessage(messages, index)) {
      return [];
    }
    const content = userMessageContent(message);
    if (!content) return [message];

    const nextContent = content.filter(
      (part) => !isRuntimeTurnContextPart(part),
    );
    if (nextContent.length === content.length) return [message];
    if (nextContent.length === 0) return [];
    return [withUserContent(message, nextContent)];
  });
}
