import type { ThreadEventStore } from "@/threads/history";
import type { ThreadMessageSearchStore } from "@/threads/message-search";
import type { ThreadStore } from "@/threads/store";

export interface AppStores {
  threads: ThreadStore;
  events: ThreadEventStore;
  search: ThreadMessageSearchStore;
}

export interface ThreadsContext {
  stores: AppStores;
  threadTitles: Map<string, Promise<string | undefined>>;
}
