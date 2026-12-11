/** One relevant chat-message match from a prior conversation. */
export interface ThreadMessageSearchResult {
  channelName?: string;
  conversationId: string;
  excerpt: string;
  messageCreatedAtMs: number;
  messageId: string;
  providerDestinationId: string;
  role: "assistant" | "user";
}

/** Optional filters that narrow retained public message search. */
export interface ThreadMessageSearchFilters {
  /** Only conversations active at or after this time. */
  afterMs?: number;
  /** An object that the Conversation links, by its reference or its link (`resolveAnnotationFilter`). */
  annotation?: string;
  /** Only conversations active before this time. */
  beforeMs?: number;
  /** Slack channel id of the conversation destination. */
  channelId?: string;
  /** Full-text query over retained visible message text. */
  query?: string;
}

/** Search retained public messages within an authorized workspace. */
export interface ThreadMessageSearchStore {
  search(args: {
    currentConversationId: string;
    filters: ThreadMessageSearchFilters;
    limit: number;
  }): Promise<ThreadMessageSearchResult[]>;
}
