import type { ThreadNoticeKind } from "@/threads/history";
import type { ThreadAuthor, ThreadMessageMeta } from "@/threads/message-meta";

type ThreadRole = "assistant" | "system" | "user";

export interface ThreadMessage {
  author?: ThreadAuthor;
  authorIdentityId?: string;
  createdAtMs: number;
  id: string;
  meta?: ThreadMessageMeta;
  noticeKind?: ThreadNoticeKind;
  role: ThreadRole;
  seq?: number;
  text: string;
}

export interface ThreadState {
  historyFromSeq?: number | undefined;
  messages: ThreadMessage[];
}

export function emptyThreadState(): ThreadState {
  return { messages: [] };
}
