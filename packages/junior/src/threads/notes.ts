import { turnFailureLabels } from "@/threads/turn-failure-labels";
import type { ThreadsContext } from "@/threads/context";
import type { ThreadTurnFailureCode } from "./history";
import { threadNoteEvent, MAX_THREAD_NOTE_CHARS } from "./structured-events";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/core/history/host-event-types";

function failedTurnNote(
  failureCode: ThreadTurnFailureCode,
  eventId: string | undefined,
): string {
  const reference = eventId ? ` Error reference: event_id=${eventId}.` : "";
  const seen =
    failureCode === "delivery_failed"
      ? "Your reply was not delivered, so the person did not see it. They may have seen an error reply."
      : "The person may have seen an error reply or no reply.";
  return `Your previous turn failed before it finished. ${seen}${reference} Do not assume that request was completed.`;
}

const MAX_THREAD_NOTES_PER_TURN = 20;

export async function addThreadNote(
  app: { stores: Pick<ThreadsContext["stores"], "events"> },
  input: {
    threadId: string;
    createdAtMs: number;
    key: string;
    text: string;
  },
): Promise<void> {
  const line = input.text.replace(/\s+/g, " ").trim();
  const text =
    line.length > MAX_THREAD_NOTE_CHARS
      ? `${line.slice(0, MAX_THREAD_NOTE_CHARS - 1)}…`
      : line;
  await app.stores.events.append(
    input.threadId,
    [
      {
        createdAtMs: input.createdAtMs,
        idempotencyKey: `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:conversation_note:${input.key}`,
        data: {
          type: "structured_event",
          namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
          name: threadNoteEvent.eventName,
          version: threadNoteEvent.version,
          content: threadNoteEvent.parse({ text }),
        },
      },
    ],
    { activity: "preserve" },
  );
}

export async function loadTurnThreadNotes(
  app: Pick<ThreadsContext, "stores">,
  input: {
    threadId: string;
    turnId: string;
  },
): Promise<string[]> {
  const newestFirst: string[] = [];
  let foundTurn = false;
  let beforeSeq: number | undefined;
  /* oxlint-disable no-await-in-loop -- Each page starts before the oldest event of the page before. */
  scan: while (true) {
    const page = await app.stores.events.query(input.threadId, {
      beforeSeq,
      limit: 100,
      types: ["turn_started", "turn_failed", "structured_event"],
    });
    for (const { data } of [...page.events].reverse()) {
      if (data.type === "turn_started") {
        if (foundTurn) break scan;
        if (data.turnId !== input.turnId) return [];
        foundTurn = true;
      } else if (foundTurn && data.type === "turn_failed") {
        newestFirst.push(
          failedTurnNote(turnFailureLabels(data).failureCode, data.eventId),
        );
        if (newestFirst.length === MAX_THREAD_NOTES_PER_TURN) break scan;
      } else if (
        foundTurn &&
        data.type === "structured_event" &&
        data.namespace === JUNIOR_NATIVE_EVENT_NAMESPACE &&
        data.name === threadNoteEvent.eventName &&
        data.version === threadNoteEvent.version
      ) {
        newestFirst.push(threadNoteEvent.parse(data.content)["text"] as string);
        if (newestFirst.length === MAX_THREAD_NOTES_PER_TURN) break scan;
      }
    }
    if (!page.hasOlder || page.events.length === 0) break;
    beforeSeq = page.events[0]!.seq;
  }
  /* oxlint-enable no-await-in-loop */
  return newestFirst.reverse();
}
