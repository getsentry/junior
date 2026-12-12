import {
  ARTIFACT_SIGN_IN_BLOCKED_MESSAGE,
  artifactOpenPath,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import {
  CircleAlert,
  ExternalLink,
  MousePointer2,
  RotateCw,
} from "lucide-react";
import {
  createContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { DetailsPanel } from "../components/DetailsPanel";
import { Button, buttonVariants } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { formatRelativeTime } from "../time";
import { ArtifactVersionPicker } from "./ArtifactVersionPicker";
import { useArtifactComments } from "./artifactComments";
import { useArtifactVersions } from "./artifactVersions";
import { useArtifactPreviewOpening } from "./useArtifactPreviewOpening";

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
  conversationId: string;
  onClose(): void;
}) {
  const slug = props.card.subject?.id ?? "";
  const comments = useArtifactComments();
  const opening = useArtifactPreviewOpening(props.conversationId, slug);
  const versions = useArtifactVersions(props.conversationId, slug);
  const [selectedSha, setSelectedSha] = useState<string>();
  const selected = versions.versions.find(
    (version) => version.commitSha === selectedSha,
  );
  const url = new URL(selected?.url ?? props.card.url);
  // A saved version serves whether or not the dev preview runs.
  const running = selected !== undefined || opening.state === "running";
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [blockedHref, setBlockedHref] = useState<string>();
  const blocked = blockedHref === url.href;
  useEffect(() => {
    const frame = frameRef.current;
    if (!running || !frame) return undefined;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== frame.contentWindow || event.origin !== url.origin) {
        return;
      }
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        "type" in event.data &&
        event.data.type === ARTIFACT_SIGN_IN_BLOCKED_MESSAGE
      ) {
        setBlockedHref(url.href);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [running, url.href, url.origin]);
  const connect = comments?.connect;
  useEffect(() => {
    if (!running || !frameRef.current || !connect) return undefined;
    return connect(frameRef.current);
  }, [connect, running, url.href]);
  return (
    <DetailsPanel
      actions={
        <>
          <ArtifactVersionPicker
            onSelect={(version) => setSelectedSha(version?.commitSha)}
            selected={selected}
            versions={versions}
          />
          {/* Only a page with the comments script answers `ready`. */}
          {running && comments?.ready ? (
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
          {running ? (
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
          ) : null}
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
      {!running && opening.state === "opening" ? (
        <PreviewStatus
          description="Getting it ready to work on. This can take a minute."
          icon={<Spinner className="size-5 text-dashboard-text-muted" />}
          title="Opening the preview"
        />
      ) : !running && opening.state === "failed" ? (
        <PreviewStatus
          action={
            <Button
              className="gap-1.5"
              onClick={opening.retry}
              variant="outline"
            >
              <RotateCw aria-hidden="true" size={14} />
              Try again
            </Button>
          }
          description="It didn't start running."
          icon={
            <CircleAlert aria-hidden="true" className="size-5 text-rose-400" />
          }
          title="The preview didn't open"
        />
      ) : running && blocked ? (
        <PreviewStatus
          action={
            <a
              className={buttonVariants({
                variant: "outline",
                className: "gap-1.5",
              })}
              href={url.href}
              rel="noreferrer"
              target="_blank"
            >
              <ExternalLink aria-hidden="true" size={14} />
              Open in a new tab
            </a>
          }
          description="This browser can't show it here."
          icon={
            <ExternalLink
              aria-hidden="true"
              className="size-5 text-dashboard-text-muted"
            />
          }
          title="Open the preview in a new tab"
        />
      ) : (
        <div className="flex h-full flex-col">
          {selected && !selected.published ? (
            <div className="flex flex-none items-center gap-3 border-b border-dashboard-border bg-dashboard-surface-raised px-4 py-2 text-sm text-dashboard-text-muted">
              <span className="min-w-0 flex-1 truncate">
                You're looking at the version from{" "}
                {formatRelativeTime(selected.createdAt)}.
              </span>
              <button
                className="flex-none cursor-pointer text-dashboard-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
                onClick={() => setSelectedSha(undefined)}
                type="button"
              >
                Back to unpublished changes
              </button>
            </div>
          ) : null}
          {/* The frame starts at the dashboard, where the viewer is signed in,
          so the artifact host can sign the frame in too. A frame takes the
          pointer from the page, so it lets go while a resize drag runs. */}
          <iframe
            className="block min-h-[60dvh] w-full flex-1 border-0 [body:has([data-separator=active])_&]:pointer-events-none"
            key={url.href}
            ref={frameRef}
            src={artifactOpenPath(url.host, `${url.pathname}${url.search}`)}
            title={props.card.title}
          />
        </div>
      )}
    </DetailsPanel>
  );
}

function PreviewStatus(props: {
  action?: ReactNode;
  description: string;
  icon: ReactNode;
  title: string;
}) {
  return (
    <div
      className="flex h-full min-h-[60dvh] flex-col items-center justify-center gap-3 px-6 text-center"
      role="status"
    >
      {props.icon}
      <div>
        <p className="m-0 text-sm font-medium text-dashboard-text">
          {props.title}
        </p>
        <p className="m-0 mt-1 text-sm text-dashboard-text-muted">
          {props.description}
        </p>
      </div>
      {props.action}
    </div>
  );
}
