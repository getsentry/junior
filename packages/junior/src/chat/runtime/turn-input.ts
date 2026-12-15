import type { Message, Thread as SlackThread } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import type { LocationConfigurationService } from "@/chat/configuration/types";

export interface TurnContext {
  channelId?: string | undefined;
  actorId?: string | undefined;
  conversationId: string;
  slackThreadId?: string | undefined;
  runId?: string | undefined;
}

export interface TurnMessageText {
  rawText: string;
  userText: string;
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
  slackThread: SlackThread;
}

function combineTextParts(queuedTexts: readonly string[], latestText: string) {
  const parts = [...queuedTexts, latestText].filter(
    (part) => part.trim().length > 0,
  );
  return parts.length > 0 ? parts.join("\n\n") : latestText;
}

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
  };
}
