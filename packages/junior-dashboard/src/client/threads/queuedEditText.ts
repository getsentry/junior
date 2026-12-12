import * as z from "zod";

// An edit moves queued text into the draft before its cancel lands. When the
// cancel fails, the message stays queued and its text stays in the draft. A
// retry must not add the text again, also after the reply box remounts, so
// the ids live in local storage next to the saved draft.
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
    // Without the store, a retry can add the text again.
    return new Set();
  }
}

/** True when the text of this queued message is already in the draft. */
export function queuedTextInDraft(
  threadId: string,
  inboundMessageId: string,
): boolean {
  return readIds(threadId).has(inboundMessageId);
}

/** Record whether the text of a queued message is in the draft. */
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
  } catch {
    // Without the store, a retry can add the text again.
  }
}
