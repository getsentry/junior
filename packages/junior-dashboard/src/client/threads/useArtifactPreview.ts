import { resolveMessageCards } from "@sentry/junior/api/schema";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";

import { hasPanelSpace } from "../components/DetailsPanel";
import {
  isArtifactPreviewCard,
  isPublishedArtifactCard,
  type ArtifactCard,
} from "./ArtifactPreviewPanel";
import { useArtifactCommentsStore } from "./artifactComments";
import type { ThreadSnapshot } from "./queries";
import {
  THREAD_PREVIEW_EDIT_PARAM,
  THREAD_PREVIEW_PARAM,
} from "./threadRoutes";

export function useArtifactPreview(
  threadId: string,
  detail: ThreadSnapshot | undefined,
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const slug = searchParams.get(THREAD_PREVIEW_PARAM);
  const annotations = detail?.annotations;
  const [preview, published] = useMemo(() => {
    let previewCard: ArtifactCard | undefined;
    let publishedCard: ArtifactCard | undefined;
    if (!slug) return [previewCard, publishedCard];
    for (const annotation of annotations ?? []) {
      if (annotation.kind !== "object" || annotation.subject?.id !== slug) {
        continue;
      }
      if (isArtifactPreviewCard(annotation)) previewCard ??= annotation;
      else if (isPublishedArtifactCard(annotation))
        publishedCard ??= annotation;
    }
    return [previewCard, previewCard ? undefined : publishedCard];
  }, [annotations, slug]);
  const editing = searchParams.get(THREAD_PREVIEW_EDIT_PARAM) === "1";
  const setPreview = useCallback(
    (card: ArtifactCard | undefined, edit = false) =>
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
  return [
    preview,
    setPreview,
    comments,
    editing,
    setEditing,
    published,
  ] as const;
}

function useAutoOpenArtifactPreview(props: {
  threadId: string;
  detail: ThreadSnapshot | undefined;
  open(card: ArtifactCard, edit: boolean): void;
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
      .filter(
        (item) => isArtifactPreviewCard(item) || isPublishedArtifactCard(item),
      )
      .at(-1);
    if (card) open(card, isArtifactPreviewCard(card));
  }, [threadId, detail, open]);
}
