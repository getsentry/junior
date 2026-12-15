import { useEffect, useRef } from "react";
import type { ThreadReportEvent } from "@sentry/junior/api/schema";

import { messageEventSeq } from "./threadRoutes";
import { unheldLinkStart } from "./transcriptAroundHistory";

const HIGHLIGHT_MS = 2_000;

export function useMessageLinkJump(input: {
  content: HTMLElement | null;
  events: readonly ThreadReportEvent[] | undefined;
  link: { event: number } | { message: string } | undefined;
  showRow: (row: Element, options?: { instant?: boolean }) => boolean;
}): number | undefined {
  const { content, events, link, showRow } = input;
  const shownRef = useRef<string>(undefined);
  const linkKey =
    link === undefined
      ? undefined
      : "message" in link
        ? `message:${link.message}`
        : `event:${link.event}`;
  const seq =
    link === undefined
      ? undefined
      : "message" in link
        ? messageEventSeq(events, link.message)
        : unheldLinkStart(events, link)
          ? undefined
          : link.event;
  const nearestBefore = link !== undefined && "event" in link;
  useEffect(() => {
    if (!content || seq === undefined || shownRef.current === linkKey) {
      return;
    }
    const rows = Array.from(content.querySelectorAll("[data-transcript-seq]"));
    const rowSeq = (row: Element) =>
      Number(row.getAttribute("data-transcript-seq"));
    const row =
      rows.find((candidate) => rowSeq(candidate) >= seq) ??
      (nearestBefore
        ? rows.filter((candidate) => rowSeq(candidate) < seq).at(-1)
        : undefined);
    if (!row) return;
    shownRef.current = linkKey;
    showRow(row, { instant: true });
    markTranscriptRow(row);
  }, [content, events, linkKey, nearestBefore, seq, showRow]);
  return seq;
}

export function markTranscriptRow(row: Element) {
  row.setAttribute("data-highlighted", "");
  window.setTimeout(
    () => row.removeAttribute("data-highlighted"),
    HIGHLIGHT_MS,
  );
}
