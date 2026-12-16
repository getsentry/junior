export type ReactionTarget = {
  conversationId: string;
  messageId: string;
};

export type ReactionRenderer = (emoji: string) => Promise<boolean>;
