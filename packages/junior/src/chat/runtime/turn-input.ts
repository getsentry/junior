export interface TurnMessageText {
  rawText: string;
  userText: string;
}

export interface TurnToolInvocation {
  params: Record<string, unknown>;
  toolName: string;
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
