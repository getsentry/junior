import { resolveMessageCards } from "@sentry/junior/api/schema";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";

import { hasPanelSpace } from "../components/DetailsPanel";
import {
  isArtifactPreviewCard,
  type ArtifactPreviewCard,
} from "./ArtifactPreviewPanel";
import { useArtifactCommentsStore } from "./artifactComments";
import type { ThreadSnapshot } from "./queries";
import { THREAD_PREVIEW_PARAM } from "./threadRoutes";

/**
 * The dev preview open beside a Thread, the setter that opens or closes it,
 * and its comments. The URL names the open preview, so a reload or a shared
 * link opens it again. A preview that a reply posts opens itself.
 */
export function useArtifactPreview(
  conversationId: string,
  detail: ThreadSnapshot | undefined,
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const slug = searchParams.get(THREAD_PREVIEW_PARAM);
  const annotations = detail?.annotations;
  const preview = useMemo(() => {
    if (!slug) return undefined;
    for (const annotation of annotations ?? []) {
      if (
        annotation.kind === "object" &&
        isArtifactPreviewCard(annotation) &&
        annotation.subject?.id === slug
      ) {
        return annotation;
      }
    }
    return undefined;
  }, [annotations, slug]);
  const setPreview = useCallback(
    (card: ArtifactPreviewCard | undefined) =>
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          const id = card?.subject?.id;
          if (id) next.set(THREAD_PREVIEW_PARAM, id);
          else next.delete(THREAD_PREVIEW_PARAM);
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  const comments = useArtifactCommentsStore(preview, conversationId);
  useAutoOpenArtifactPreview({ conversationId, detail, open: setPreview });
  return [preview, setPreview, comments] as const;
}

/**
 * Open a dev preview beside the transcript when a reply posts its card
 * while the reader watches. Cards that were there when the page opened, or
 * that an older page loads, stay closed. On a narrow screen the preview is
 * a sheet over the transcript, so only a click opens it there.
 */
function useAutoOpenArtifactPreview(props: {
  conversationId: string;
  /** The latest events, which grow as the Conversation goes on. */
  detail: ThreadSnapshot | undefined;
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
