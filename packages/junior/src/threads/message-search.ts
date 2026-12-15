export interface ThreadMessageSearchResult {
  channelName?: string;
  conversationId: string;
  excerpt: string;
  messageCreatedAtMs: number;
  messageId: string;
  providerDestinationId: string;
  role: "assistant" | "user";
}

export interface ThreadMessageSearchFilters {
  afterMs?: number;
  annotation?: string;
  beforeMs?: number;
  channelId?: string;
  query?: string;
}

export interface ThreadMessageSearchStore {
  search(args: {
    currentConversationId: string;
    filters: ThreadMessageSearchFilters;
    limit: number;
  }): Promise<ThreadMessageSearchResult[]>;
}
