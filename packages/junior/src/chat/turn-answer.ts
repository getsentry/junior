/**
 * Answer of a gated Turn.
 *
 * Only an explicit answer tool can post. A Lead can end silently.
 * An Automation run must give an answer.
 */
import * as z from "zod";
import {
  leadReaction,
  requestOutcomes,
  type RequestOutcomes,
  type LeadReaction,
} from "@/lead/decision";
import type { TurnBehavior } from "@/threads/kind-behavior";
import {
  REPORT_BLOCKED_TOOL_NAME,
  type BlockedReport,
} from "@/chat/child-agents/blocked-report";
import { NO_REPLY_TOOL_NAME, type NoReply } from "@/chat/no-reply";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  isAssistantMessage,
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";
import { sanitizeAssistantText } from "@/chat/services/assistant-reply";

export const REPLY_TOOL_NAME = "reply";

export function isAnswerToolName(name: string): boolean {
  return (
    name === REPLY_TOOL_NAME ||
    name === NO_REPLY_TOOL_NAME ||
    name === REPORT_BLOCKED_TOOL_NAME
  );
}

/**
 * The `reply` call of a gated Turn. Its tool call id keys the delivery, so a
 * retried delivery does not send it twice.
 */
export type Reply = {
  text: string;
  toolCallId: string;
  requests?: RequestOutcomes | undefined;
};

export type TurnAnswer =
  | { reply: Reply }
  | { noReply: NoReply }
  | { blocked: BlockedReport };

export const replyTextSchema = z
  .string()
  .transform(sanitizeAssistantText)
  .pipe(z.string().min(1));

const replySchema = z.object({
  text: replyTextSchema,
  requests: requestOutcomes.optional(),
});
const noReplySchema = z.object({ note: z.string().trim().min(1).optional() });
const blockedSchema = z.object({ missing: z.string().trim().min(1) });

/*
 * TODO(dcramer): Remove one release after #3060 step 3. An Automation run that
 * was in progress at deploy can have this result from an earlier slice.
 */
const LEGACY_FINISH_AUTOMATION_RUN_TOOL_NAME = "finishAutomationRun";
const legacyResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("send_message"), message: replyTextSchema }),
  z.object({ result: z.literal("no_action"), reason: z.string() }),
  z.object({ result: z.literal("misconfigured"), reason: z.string().min(1) }),
]);

function parseAnswer(
  toolName: string | undefined,
  details: unknown,
  toolCallId: string,
): TurnAnswer | undefined {
  switch (toolName) {
    case REPLY_TOOL_NAME: {
      const parsed = replySchema.safeParse(details);
      return parsed.success
        ? { reply: { ...parsed.data, toolCallId } }
        : undefined;
    }
    case NO_REPLY_TOOL_NAME: {
      const parsed = noReplySchema.safeParse(details);
      return parsed.success ? { noReply: parsed.data } : undefined;
    }
    case REPORT_BLOCKED_TOOL_NAME: {
      const parsed = blockedSchema.safeParse(details);
      return parsed.success ? { blocked: parsed.data } : undefined;
    }
    case LEGACY_FINISH_AUTOMATION_RUN_TOOL_NAME: {
      const parsed = legacyResultSchema.safeParse(details);
      if (!parsed.success) return undefined;
      switch (parsed.data.result) {
        case "send_message":
          return { reply: { text: parsed.data.message, toolCallId } };
        case "no_action":
          return { noReply: {} };
        case "misconfigured":
          return { blocked: { missing: parsed.data.reason } };
      }
    }
    default:
      return undefined;
  }
}

export function readTurnAnswer(
  messages: readonly unknown[],
): TurnAnswer | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isToolResultMessage(message) || isToolResultError(message)) {
      continue;
    }
    const answer = parseAnswer(
      normalizeToolNameFromResult(message),
      message.details,
      message.toolCallId,
    );
    if (answer) return answer;
  }
  return undefined;
}

export const MISSING_ANSWER_REMINDER = `This Turn has not ended. Your text was not delivered. Call \`${REPLY_TOOL_NAME}\`, \`${NO_REPLY_TOOL_NAME}\`, or \`${REPORT_BLOCKED_TOOL_NAME}\` now.`;

const LEAD_REMINDER =
  "Your text was private. The person got no reply, reaction, question, or started work. Answer now with reply, react, askUserQuestion, startAgent, or messageAgent.";

const started = z.object({
  thread_id: z.string(),
  delivery: z.enum(["started", "queued"]).optional(),
});
const asked = z.object({ awaits_answer: z.literal(true) });

function askedQuestion(message: PiMessage): boolean {
  return (
    isToolResultMessage(message) &&
    !isToolResultError(message) &&
    normalizeToolNameFromResult(message) === "askUserQuestion" &&
    asked.safeParse(message.details).success
  );
}

/** Read accepted reactions in this Turn. A failed Turn applies none. */
export function leadReactions(messages: readonly PiMessage[]): LeadReaction[] {
  return messages.flatMap((message) => {
    if (
      !isToolResultMessage(message) ||
      isToolResultError(message) ||
      normalizeToolNameFromResult(message) !== "react"
    )
      return [];
    const result = leadReaction.safeParse(message.details);
    return result.success ? [result.data] : [];
  });
}

function acknowledged(message: PiMessage): boolean {
  if (!isToolResultMessage(message) || isToolResultError(message)) return false;
  switch (normalizeToolNameFromResult(message)) {
    case "startAgent":
    case "messageAgent":
      return started.safeParse(message.details).success;
    case "askUserQuestion":
      return askedQuestion(message);
    case "react":
      return leadReaction.safeParse(message.details).success;
    default:
      return false;
  }
}

/** Choose the one reminder this Turn can get, including after a resume. */
export function answerReminder(
  messages: readonly PiMessage[],
  behavior?: Pick<TurnBehavior, "promptMode" | "sender">,
): string | undefined {
  const lead = behavior?.promptMode === "lead";
  if (lead && (behavior.sender !== "person" || messages.some(acknowledged)))
    return undefined;
  if (readTurnAnswer(messages)) return undefined;
  const reminder = lead ? LEAD_REMINDER : MISSING_ANSWER_REMINDER;
  const reminded = messages.some((message) => {
    if (message.role !== "user") return false;
    const { content } = message;
    return typeof content === "string"
      ? content === reminder
      : content.length === 1 &&
          content[0]?.type === "text" &&
          content[0].text === reminder;
  });
  return reminded ? undefined : reminder;
}

export function remindMissingAnswer(
  messages: readonly PiMessage[],
  turnMessages: readonly PiMessage[],
  behavior?: TurnBehavior,
): PiMessage[] | undefined {
  const last = messages.at(-1);
  const reminder = answerReminder(turnMessages, behavior);
  if (!isAssistantMessage(last) || last.stopReason !== "stop" || !reminder) {
    return undefined;
  }
  return [
    ...messages,
    {
      role: "user",
      content: [{ type: "text", text: reminder }],
      timestamp: Date.now(),
    },
  ];
}
