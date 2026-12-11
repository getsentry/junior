import {
  artifactOpenPath,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import { ExternalLink, MousePointer2 } from "lucide-react";
import { createContext, useEffect, useRef } from "react";

import { DetailsPanel } from "../components/DetailsPanel";
import { buttonVariants } from "../components/ui/button";
import { useArtifactComments } from "./artifactComments";

/** The card of an artifact's dev preview, with the link that it opens. */
export type ArtifactPreviewCard = OwnedObjectAnnotation & { url: string };

/**
 * Open a dev preview beside the Conversation. Null where no Conversation
 * page shows the card, so the card links out instead. A published artifact
 * always links out.
 */
export const OpenArtifactPreviewContext = createContext<
  ((card: ArtifactPreviewCard) => void) | null
>(null);

/** Report whether a card is an artifact's dev preview. */
export function isArtifactPreviewCard(
  card: OwnedObjectAnnotation,
): card is ArtifactPreviewCard {
  return (
    card.plugin === "junior" &&
    card.subject?.kind === "artifact_preview" &&
    Boolean(card.url)
  );
}

/** Show an artifact's dev preview beside its Conversation. */
export function ArtifactPreviewPanel(props: {
  card: ArtifactPreviewCard;
  onClose(): void;
}) {
  const url = new URL(props.card.url);
  const comments = useArtifactComments();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const connect = comments?.connect;
  useEffect(() => {
    if (!frameRef.current || !connect) return undefined;
    return connect(frameRef.current);
  }, [connect, url.href]);
  return (
    <DetailsPanel
      actions={
        <>
          {/* Only a page with the comments script answers `ready`. */}
          {comments?.ready ? (
            <button
              aria-pressed={comments.selecting}
              className={buttonVariants({
                variant: "outline",
                className:
                  "h-8 gap-1.5 px-2.5 aria-pressed:border-dashboard-accent aria-pressed:bg-dashboard-accent/15 aria-pressed:text-dashboard-accent-text",
              })}
              onClick={() => comments.setSelecting(!comments.selecting)}
              title="Select an element or text to comment on"
              type="button"
            >
              <MousePointer2 aria-hidden="true" size={14} />
              Select
            </button>
          ) : null}
          <a
            aria-label="Open in a new tab"
            className={buttonVariants({ size: "icon", variant: "ghost" })}
            href={url.href}
            rel="noreferrer"
            target="_blank"
            title="Open in a new tab"
          >
            <ExternalLink aria-hidden="true" size={15} />
          </a>
        </>
      }
      label="Dev preview"
      onClose={props.onClose}
      sheetTitle={props.card.title}
      title={
        <h2 className="m-0 truncate text-base font-semibold text-dashboard-text">
          {props.card.title}
        </h2>
      }
    >
      {/* The frame starts at the dashboard, where the viewer is signed in,
          so the artifact host can sign the frame in too. A frame takes the
          pointer from the page, so it lets go while a resize drag runs. */}
      <iframe
        className="block h-full min-h-[60dvh] w-full border-0 [body:has([data-separator=active])_&]:pointer-events-none"
        key={url.href}
        ref={frameRef}
        src={artifactOpenPath(url.host, `${url.pathname}${url.search}`)}
        title={props.card.title}
      />
    </DetailsPanel>
  );
}
