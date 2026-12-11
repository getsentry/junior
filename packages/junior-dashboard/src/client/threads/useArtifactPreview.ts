import { resolveMessageCards } from "@sentry/junior/api/schema";
import { useEffect, useRef, useState } from "react";

import { hasPanelSpace } from "../components/DetailsPanel";
import {
  isArtifactPreviewCard,
  type ArtifactPreviewCard,
} from "./ArtifactPreviewPanel";
import { useArtifactCommentsStore } from "./artifactComments";
import type { ThreadSnapshot } from "./queries";

/**
 * The dev preview open beside a Conversation, the setter that opens or
 * closes it, and its comments. A preview that a reply posts opens itself.
 */
export function useArtifactPreview(
  threadId: string,
  detail: ThreadSnapshot | undefined,
) {
  const [preview, setPreview] = useState<ArtifactPreviewCard>();
  const comments = useArtifactCommentsStore(preview);
  useAutoOpenArtifactPreview({ threadId, detail, open: setPreview });
  return [preview, setPreview, comments] as const;
}

/**
 * Open a dev preview beside the transcript when a reply posts its card
 * while the reader watches. Cards that were there when the page opened, or
 * that an older page loads, stay closed. On a narrow screen the preview is
 * a sheet over the transcript, so only a click opens it there.
 */
function useAutoOpenArtifactPreview(props: {
  threadId: string;
  /** The latest events, which grow as the Conversation goes on. */
  detail: ThreadSnapshot | undefined;
  open(card: ArtifactPreviewCard): void;
}) {
  const seen = useRef<{ threadId: string; seq: number }>(undefined);
  const { threadId, detail, open } = props;
  useEffect(() => {
    if (detail?.threadId !== threadId) return;
    const lastSeq = detail.events.at(-1)?.seq ?? -1;
    const before = seen.current;
    seen.current = { threadId, seq: lastSeq };
    if (before?.threadId !== threadId) return;
    if (!hasPanelSpace()) return;
    const card = detail.events
      .filter((event) => event.seq > before.seq)
      .flatMap((event) =>
        event.data.type === "message" && event.data.cards
          ? resolveMessageCards(event.data.cards, detail.annotations ?? [])
          : [],
      )
      .filter(isArtifactPreviewCard)
      .at(-1);
    if (card) open(card);
  }, [threadId, detail, open]);
}
