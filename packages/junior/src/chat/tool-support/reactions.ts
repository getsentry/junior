export type ReactionTarget = {
  threadId: string;
  messageId: string;
};

export type ReactionRenderer = (emoji: string) => Promise<boolean>;
