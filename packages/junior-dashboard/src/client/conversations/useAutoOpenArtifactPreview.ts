import { resolveMessageCards } from "@sentry/junior/api/schema";
import { useEffect, useRef } from "react";

import { hasPanelSpace } from "../components/DetailsPanel";
import {
  isArtifactPreviewCard,
  type ArtifactPreviewCard,
} from "./ArtifactPreviewPanel";
import type { ConversationSnapshot } from "./queries";

/**
 * Open a dev preview beside the transcript when a reply posts its card
 * while the reader watches. Cards that were there when the page opened, or
 * that an older page loads, stay closed. On a narrow screen the preview is
 * a sheet over the transcript, so only a click opens it there.
 */
export function useAutoOpenArtifactPreview(props: {
  conversationId: string;
  /** The latest events, which grow as the Conversation goes on. */
  detail: ConversationSnapshot | undefined;
  open(card: ArtifactPreviewCard): void;
}) {
  const seen = useRef<{ conversationId: string; seq: number }>(undefined);
  const { conversationId, detail, open } = props;
  useEffect(() => {
    if (detail?.conversationId !== conversationId) return;
    const lastSeq = detail.events.at(-1)?.seq ?? -1;
    const before = seen.current;
    seen.current = { conversationId, seq: lastSeq };
    if (before?.conversationId !== conversationId) return;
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
  }, [conversationId, detail, open]);
}
