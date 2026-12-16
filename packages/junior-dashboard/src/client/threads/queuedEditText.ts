import * as z from "zod";

const STORAGE_PREFIX = "junior:dashboard:queued-edit-text:";

const idsSchema = z.array(z.string());

function storageKey(threadId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(threadId)}`;
}

function readIds(threadId: string): Set<string> {
  try {
    const parsed = idsSchema.safeParse(
      JSON.parse(window.localStorage.getItem(storageKey(threadId)) ?? "[]"),
    );
    return new Set(parsed.success ? parsed.data : []);
  } catch {
    return new Set();
  }
}

export function queuedTextInDraft(
  threadId: string,
  inboundMessageId: string,
): boolean {
  return readIds(threadId).has(inboundMessageId);
}

export function setQueuedTextInDraft(
  threadId: string,
  inboundMessageId: string,
  inDraft: boolean,
): void {
  const ids = readIds(threadId);
  if (inDraft) ids.add(inboundMessageId);
  else ids.delete(inboundMessageId);
  try {
    if (ids.size) {
      window.localStorage.setItem(
        storageKey(threadId),
        JSON.stringify([...ids]),
      );
    } else {
      window.localStorage.removeItem(storageKey(threadId));
    }
  } catch {}
}
