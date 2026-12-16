import {
  ARTIFACT_SIGN_IN_BLOCKED_MESSAGE,
  artifactOpenPath,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import {
  CircleAlert,
  ExternalLink,
  MousePointer2,
  Pencil,
  RotateCw,
} from "lucide-react";
import {
  createContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { getDashboardAgentName } from "../agentName";
import { DetailsPanel } from "../components/DetailsPanel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button, buttonVariants } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { cn } from "../styles";
import { useSearchParams } from "react-router";

import { formatRelativeTime } from "../time";
import { ArtifactHistoryMenu } from "./ArtifactHistoryMenu";
import { useArtifactComments } from "./artifactComments";
import { useArtifactVersions } from "./artifactVersions";
import { THREAD_MESSAGE_PARAM } from "./threadRoutes";
import { useArtifactPreviewOpening } from "./useArtifactPreviewOpening";
import { useFrameSwap } from "./useFrameSwap";

export type ArtifactPreviewCard = OwnedObjectAnnotation & { url: string };

export const OpenArtifactPreviewContext = createContext<
  ((card: ArtifactPreviewCard) => void) | null
>(null);

export function isArtifactPreviewCard(
  card: OwnedObjectAnnotation,
): card is ArtifactPreviewCard {
  return (
    card.plugin === "junior" &&
    card.subject?.kind === "artifact_preview" &&
    Boolean(card.url)
  );
}

export function ArtifactPreviewPanel(props: {
  card: ArtifactPreviewCard;
  conversationId: string;
  editing: boolean;
  onClose(): void;
  onEditingChange(editing: boolean): void;
  lastEventSeq: number | undefined;
  working: boolean;
}) {
  const slug = props.card.subject?.id ?? "";
  const comments = useArtifactComments();
  const versions = useArtifactVersions(slug);
  const [confirming, setConfirming] = useState(false);
  const live = versions.versions.find((version) => version.published);
  const editing = props.editing || (versions.loaded && !live);
  const { draftBuildUrl, refresh } = versions;
  useEffect(() => {
    if (editing && props.working) refresh();
  }, [editing, props.working, props.lastEventSeq, refresh]);
  const opening = useArtifactPreviewOpening(
    props.conversationId,
    slug,
    editing && versions.loaded && !draftBuildUrl,
  );
  const [selectedSha, setSelectedSha] = useState<string>();
  const [comparingLive, setComparingLive] = useState(false);
  const [, setSearchParams] = useSearchParams();
  const showMessage = (messageId: string) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set(THREAD_MESSAGE_PARAM, messageId);
        return next;
      },
      { replace: true },
    );
  const shown = editing
    ? undefined
    : (versions.versions.find((version) => version.commitSha === selectedSha) ??
      live);
  const href = editing
    ? comparingLive && live
      ? live.url
      : (draftBuildUrl ?? props.card.url)
    : shown?.url;
  const url = href ? new URL(href) : undefined;
  const running =
    editing && !draftBuildUrl ? opening.state === "running" : url !== undefined;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [blockedHref, setBlockedHref] = useState<string>();
  const blocked = url !== undefined && blockedHref === url.href;
  const frameHref = url?.href;
  const frameOrigin = url?.origin;
  const frameKey = shown ? `${shown.commitSha} ${frameHref}` : frameHref;
  useEffect(() => {
    const frame = frameRef.current;
    if (!running || !frame || !frameHref) return undefined;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (
        event.source !== frame.contentWindow ||
        event.origin !== frameOrigin
      ) {
        return;
      }
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        "type" in event.data &&
        event.data.type === ARTIFACT_SIGN_IN_BLOCKED_MESSAGE
      ) {
        setBlockedHref(frameHref);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [running, frameKey, frameHref, frameOrigin]);
  const shownFrameRef = useRef<HTMLIFrameElement>(null);
  const newestFrame =
    running && url && frameKey && !blocked
      ? {
          key: frameKey,
          origin: url.origin,
          src:
            url.origin === window.location.origin
              ? url.href
              : artifactOpenPath(url.host, `${url.pathname}${url.search}`),
        }
      : undefined;
  const frames = useFrameSwap({
    frameRef,
    newest: newestFrame,
    shownRef: shownFrameRef,
    swap: editing && Boolean(draftBuildUrl),
  });
  const connect = comments?.connect;
  useEffect(() => {
    if (!running || !frameRef.current || !connect || !frameOrigin) {
      return undefined;
    }
    return connect(frameRef.current, frameOrigin);
  }, [connect, running, frameKey, frameOrigin]);
  const edit = () => {
    setSelectedSha(undefined);
    setComparingLive(false);
    props.onEditingChange(true);
  };
  const historyMenu =
    versions.versions.length > 0 ? (
      <ArtifactHistoryMenu
        editing={editing}
        onOpenDraft={edit}
        onSelect={(version) => {
          setSelectedSha(version.commitSha);
          setComparingLive(false);
          props.onEditingChange(false);
        }}
        onShowMessage={showMessage}
        shown={shown}
        versions={versions}
      />
    ) : null;
  const openInTab =
    running && url ? (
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
    ) : null;
  return (
    <DetailsPanel
      actions={
        editing ? (
          <>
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
            {historyMenu}
            {openInTab}
            <Button
              className="h-8 px-3"
              disabled={
                !versions.canPublish ||
                !versions.draftSavedAt ||
                versions.publishing
              }
              onClick={() =>
                props.working ? setConfirming(true) : versions.publishChanges()
              }
              title={publishBlocker(versions, props.working)}
            >
              {versions.publishing ? "Publishing…" : "Publish"}
            </Button>
          </>
        ) : (
          <>
            {historyMenu}
            {openInTab}
            {shown && !shown.published ? (
              <Button
                className="h-8 px-3"
                disabled={versions.busy}
                onClick={() => versions.publish(shown.commitSha)}
                variant="outline"
              >
                Publish this version
              </Button>
            ) : null}
            <Button className="h-8 gap-1.5 px-3" onClick={edit}>
              <Pencil aria-hidden="true" size={14} />
              Edit
            </Button>
          </>
        )
      }
      label="Dev preview"
      onClose={props.onClose}
      sheetTitle={props.card.title}
      title={
        <div className="flex min-w-0 items-center gap-3">
          <h2 className="m-0 truncate text-base font-semibold text-dashboard-text">
            {props.card.title}
          </h2>
          {shown?.published ? (
            <span className="flex flex-none items-center gap-1.5 text-sm text-dashboard-text-muted">
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-emerald-400"
              />
              Live · updated {formatRelativeTime(shown.createdAt)}
            </span>
          ) : null}
          {shown?.published && versions.draftSavedAt ? (
            <button
              className="flex-none cursor-pointer text-sm text-dashboard-needs-you hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
              onClick={edit}
              type="button"
            >
              {unpublishedLabel(versions.draftRequests.length)}
            </button>
          ) : null}
        </div>
      }
    >
      <div className="flex h-full flex-col">
        {editing ? (
          <div className="flex flex-none items-center gap-2 border-b border-dashboard-needs-you/25 bg-dashboard-needs-you/10 py-1.5 pr-2 pl-4 text-sm text-dashboard-text-subtle">
            <span
              aria-hidden="true"
              className="size-2 flex-none rounded-full border-2 border-dashboard-needs-you"
            />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold text-dashboard-needs-you">
                Draft
              </span>
              {" · "}
              {comparingLive && live
                ? `showing the live version from ${formatRelativeTime(live.createdAt)}`
                : draftStatus(versions, props.working, Boolean(live))}
            </span>
            {live && versions.draftSavedAt ? (
              <div
                aria-label="Compare"
                className="flex flex-none rounded-md border border-dashboard-border p-0.5"
                role="group"
              >
                {[
                  { label: "Live", value: true },
                  { label: "Draft", value: false },
                ].map((option) => (
                  <button
                    aria-pressed={comparingLive === option.value}
                    className="rounded px-2 py-0.5 text-xs text-dashboard-text-muted aria-pressed:bg-dashboard-text/10 aria-pressed:text-dashboard-text"
                    key={option.label}
                    onClick={() => setComparingLive(option.value)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            ) : null}
            {live ? (
              <Button
                className="h-7 px-2.5"
                onClick={() => {
                  setComparingLive(false);
                  props.onEditingChange(false);
                }}
                variant="ghost"
              >
                Done
              </Button>
            ) : null}
          </div>
        ) : null}
        {editing && versions.failed ? (
          <div
            className="flex flex-none items-start gap-2 border-b border-rose-400/25 bg-rose-400/10 px-4 py-2 text-sm text-dashboard-text"
            role="alert"
          >
            <CircleAlert
              aria-hidden="true"
              className="mt-0.5 size-4 flex-none text-rose-400"
            />
            <span className="min-w-0 flex-1">{versions.failed}</span>
          </div>
        ) : null}
        {!editing && shown && !shown.published ? (
          <div className="flex flex-none items-center gap-3 border-b border-dashboard-border bg-dashboard-surface-raised px-4 py-2 text-sm text-dashboard-text-muted">
            <span className="min-w-0 flex-1 truncate">
              You're looking at the version from{" "}
              {formatRelativeTime(shown.createdAt)}.
            </span>
            {live ? (
              <button
                className="flex-none cursor-pointer text-dashboard-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
                onClick={() => setSelectedSha(undefined)}
                type="button"
              >
                Back to live
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="min-h-0 flex-1">
          {!running && editing && opening.state === "failed" ? (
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
                <CircleAlert
                  aria-hidden="true"
                  className="size-5 text-rose-400"
                />
              }
              title="The preview didn't open"
            />
          ) : !running || !url ? (
            <PreviewStatus
              description={editing ? "This can take a minute." : undefined}
              icon={<Spinner className="size-5 text-dashboard-text-muted" />}
              title={editing ? "Getting it ready to edit" : "Opening"}
            />
          ) : blocked ? (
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
            <div className="relative h-full min-h-[60dvh]">
              {frames.frames.map(({ frame, role }) => (
                <iframe
                  aria-hidden={role === "shown" ? undefined : true}
                  className={cn(
                    FRAME_CLASS,
                    role !== "shown" && "pointer-events-none z-10 opacity-0",
                    role === "leaving" &&
                      "motion-safe:transition-opacity motion-safe:duration-150",
                  )}
                  inert={role === "shown" ? undefined : true}
                  key={frame.key}
                  onLoad={() => frames.loaded(frame.key)}
                  ref={
                    frame.key === newestFrame?.key
                      ? frameRef
                      : role === "shown"
                        ? shownFrameRef
                        : undefined
                  }
                  src={frame.src}
                  title={role === "shown" ? props.card.title : undefined}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      {confirming && versions.draftSavedAt ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(false);
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle>
              Publish while {getDashboardAgentName()} is working?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {getDashboardAgentName()} may still be changing this artifact.
              Publishing now includes only the changes saved{" "}
              {formatRelativeTime(versions.draftSavedAt)}. Later changes stay
              unpublished until you publish again.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setConfirming(false);
                  versions.publishChanges();
                }}
              >
                Publish now
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </DetailsPanel>
  );
}

const FRAME_CLASS =
  "absolute inset-0 block h-full w-full border-0 [body:has([data-separator=active])_&]:pointer-events-none";

type ArtifactVersionsState = ReturnType<typeof useArtifactVersions>;

function unpublishedLabel(count: number): string {
  if (count === 0) return "Unpublished changes";
  return count === 1 ? "1 unpublished change" : `${count} unpublished changes`;
}

function publishBlocker(
  versions: ArtifactVersionsState,
  working: boolean,
): string | undefined {
  if (!versions.canPublish) return "Join the conversation to publish";
  if (versions.publishing) return undefined;
  if (versions.draftSavedAt) return undefined;
  return working
    ? `${getDashboardAgentName()} is still making changes. You can publish them when it's done.`
    : "There are no unpublished changes";
}

function draftStatus(
  versions: ArtifactVersionsState,
  working: boolean,
  live: boolean,
): string {
  if (versions.publishing) return "publishing";
  if (versions.draftSavedAt) {
    return `unpublished changes saved ${formatRelativeTime(versions.draftSavedAt)}`;
  }
  if (working) return `${getDashboardAgentName()} is making changes`;
  return live ? "no unpublished changes" : "not published yet";
}

function PreviewStatus(props: {
  action?: ReactNode;
  description?: string;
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
        {props.description ? (
          <p className="m-0 mt-1 text-sm text-dashboard-text-muted">
            {props.description}
          </p>
        ) : null}
      </div>
      {props.action}
    </div>
  );
}
