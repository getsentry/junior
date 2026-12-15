export type ReactionTarget = {
  conversationId: string;
  messageId: string;
};

export type ReactionRenderer = {
  key: string;
  render: (emoji: string) => Promise<void>;
};
