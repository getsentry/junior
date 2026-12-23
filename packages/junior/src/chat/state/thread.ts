import type { ThreadNoticeKind } from "@/threads/history";
import type { ThreadAuthor, ThreadMessageMeta } from "@/threads/message-meta";
import * as z from "zod";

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

export interface ThreadProcessingState {
  activeTurnId?: string | undefined;
  lastCompletedAtMs?: number | undefined;
}

export interface ThreadState {
  historyFromSeq?: number | undefined;
  messages: ThreadMessage[];
  processing: ThreadProcessingState;
  schemaVersion: 1;
}

function defaultThreadState(): ThreadState {
  return {
    schemaVersion: 1,
    messages: [],
    processing: {},
  };
}

const nonEmptyString = z.string().refine((value) => value.trim().length > 0);
const optionalString = nonEmptyString.optional().catch(undefined);
const optionalNumber = z.number().optional().catch(undefined);

const storedThreadStateSchema = z.object({
  conversation: z
    .object({
      processing: z
        .object({
          activeTurnId: optionalString,
          lastCompletedAtMs: optionalNumber,
        })
        .catch(() => ({})),
    })
    .catch(() => ({ processing: {} })),
});

export function coerceThreadState(value: unknown): ThreadState {
  const parsed = storedThreadStateSchema.safeParse(value);
  if (!parsed.success) {
    return defaultThreadState();
  }

  return {
    schemaVersion: 1,
    messages: [],
    processing: parsed.data.conversation.processing,
  };
}

export function buildThreadStatePatch(thread: ThreadState): {
  conversation: Pick<ThreadState, "schemaVersion" | "processing">;
} {
  return {
    conversation: {
      schemaVersion: 1,
      processing: { ...thread.processing },
    },
  };
}
