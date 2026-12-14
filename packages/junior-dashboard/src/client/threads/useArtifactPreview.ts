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
import {
  THREAD_PREVIEW_EDIT_PARAM,
  THREAD_PREVIEW_PARAM,
} from "./threadRoutes";

/**
 * The artifact open beside a Thread, the setter that opens or closes it, its
 * comments, and whether it is open to edit. The URL names both, so a reload
 * or a shared link opens it again. A preview that a reply posts opens itself
 * to edit, since Junior works on it right then.
 */
export function useArtifactPreview(
  threadId: string,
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
  const editing = searchParams.get(THREAD_PREVIEW_EDIT_PARAM) === "1";
  const setPreview = useCallback(
    (card: ArtifactPreviewCard | undefined, edit = false) =>
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          const id = card?.subject?.id;
          if (id) next.set(THREAD_PREVIEW_PARAM, id);
          else next.delete(THREAD_PREVIEW_PARAM);
          if (id && edit) next.set(THREAD_PREVIEW_EDIT_PARAM, "1");
          else next.delete(THREAD_PREVIEW_EDIT_PARAM);
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  const setEditing = useCallback(
    (edit: boolean) => setPreview(preview, edit),
    [preview, setPreview],
  );
  const comments = useArtifactCommentsStore(preview, threadId);
  useAutoOpenArtifactPreview({ threadId, detail, open: setPreview });
  return [preview, setPreview, comments, editing, setEditing] as const;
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
  open(card: ArtifactPreviewCard, edit: boolean): void;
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
    if (card) open(card, true);
  }, [threadId, detail, open]);
}
