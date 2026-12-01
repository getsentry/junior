import type { Message, Thread } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import type { LocationConfigurationService } from "@/chat/configuration/types";

export interface TurnContext {
  channelId?: string | undefined;
  actorId?: string | undefined;
  /**
   * Durable Conversation that owns the Turn. It differs from `threadId` when
   * a Slack thread belongs to another Conversation, such as a task post.
   */
  conversationId: string;
  threadId?: string | undefined;
  runId?: string | undefined;
}

export interface TurnMessageText {
  rawText: string;
  /** The author's text, which the prompt shows as their instruction. */
  userText: string;
  /** Previews that Slack added for links and shared messages, or "". */
  linkPreviewText: string;
}

export interface TurnToolInvocation {
  params: Record<string, unknown>;
  toolName: string;
}

export interface QueuedTurnMessage extends TurnMessageText {
  explicitMention: boolean;
  message: Message;
}

export interface PrepareTurnStateInput {
  destination: Destination;
  locationConfiguration?: LocationConfigurationService | undefined;
  context: TurnContext;
  explicitMention: boolean;
  message: Message;
  queuedMessages?: QueuedTurnMessage[] | undefined;
  skipBackfill?: boolean | undefined;
  text: TurnMessageText;
  thread: Thread;
}

function combineTextParts(queuedTexts: readonly string[], latestText: string) {
  const parts = [...queuedTexts, latestText].filter(
    (part) => part.trim().length > 0,
  );
  return parts.length > 0 ? parts.join("\n\n") : latestText;
}

/** Preserve skipped Slack messages as turn input without duplicating stored state. */
export function combineTurnText(
  queuedMessages: readonly TurnMessageText[],
  latestText: TurnMessageText,
): TurnMessageText {
  return {
    rawText: combineTextParts(
      queuedMessages.map((message) => message.rawText),
      latestText.rawText,
    ),
    userText: combineTextParts(
      queuedMessages.map((message) => message.userText),
      latestText.userText,
    ),
    linkPreviewText: combineTextParts(
      queuedMessages.map((message) => message.linkPreviewText),
      latestText.linkPreviewText,
    ),
  };
}

/**
 * Return the text that the transcript keeps for one message: the author's
 * text, then the link previews.
 */
export function turnTranscriptText(
  text: Pick<TurnMessageText, "linkPreviewText" | "userText">,
): string {
  return [text.userText, text.linkPreviewText]
    .filter((part) => part.length > 0)
    .join("\n");
}
