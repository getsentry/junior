import { Check, History, MessageSquare } from "lucide-react";
import { useState, type ReactNode } from "react";

import { buttonVariants } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { cn } from "../styles";
import { formatRelativeTime } from "../time";
import type { ArtifactVersion, useArtifactVersions } from "./artifactVersions";

export function versionTitle(version: ArtifactVersion): string {
  return (
    version.request?.text ?? version.message ?? version.commitSha.slice(0, 7)
  );
}

export function ArtifactHistoryMenu(props: {
  editing: boolean;
  onOpenDraft(): void;
  onSelect(version: ArtifactVersion): void;
  onShowMessage(messageId: string): void;
  shown: ArtifactVersion | undefined;
  versions: ReturnType<typeof useArtifactVersions>;
}) {
  const [open, setOpen] = useState(false);
  const { versions } = props;
  const live = versions.versions.some((version) => version.published);
  const draftRequest = versions.draftRequests.at(-1);
  const close = (action: () => void) => () => {
    action();
    setOpen(false);
  };
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        aria-label="Changes"
        className={buttonVariants({ size: "icon", variant: "ghost" })}
        title="Changes"
      >
        <History aria-hidden="true" size={15} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-1">
        <p
          className="m-0 px-2.5 pt-2 pb-1 text-2xs font-semibold tracking-wide text-dashboard-text-faint uppercase"
          id="artifact-history"
        >
          Changes
        </p>
        <ul aria-labelledby="artifact-history" className="m-0 list-none p-0">
          {versions.draftSavedAt ? (
            <ChangeRow
              current={props.editing}
              dot={
                <span
                  aria-hidden="true"
                  className="size-2 flex-none rounded-full border-2 border-dashboard-needs-you"
                />
              }
              meta={`Saved ${formatRelativeTime(versions.draftSavedAt)}`}
              onSelect={close(props.onOpenDraft)}
              onShowMessage={
                draftRequest
                  ? close(() => props.onShowMessage(draftRequest.messageId))
                  : undefined
              }
              tag={
                <span className="flex-none rounded-full bg-dashboard-needs-you/15 px-1.5 py-px text-2xs font-medium text-dashboard-needs-you">
                  Unpublished
                </span>
              }
              title={draftRequest?.text ?? "Unpublished changes"}
            />
          ) : null}
          {versions.versions.map((version) => {
            const { request } = version;
            return (
              <ChangeRow
                current={
                  !props.editing && version.commitSha === props.shown?.commitSha
                }
                dot={
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 flex-none rounded-full",
                      version.published
                        ? "bg-emerald-400"
                        : "border border-dashboard-text-faint",
                    )}
                  />
                }
                key={version.commitSha}
                meta={formatRelativeTime(version.createdAt)}
                onSelect={close(() => props.onSelect(version))}
                onShowMessage={
                  request
                    ? close(() => props.onShowMessage(request.messageId))
                    : undefined
                }
                tag={
                  version.published ? (
                    <span className="flex-none rounded-full bg-emerald-400/15 px-1.5 py-px text-2xs font-medium text-emerald-500">
                      Live
                    </span>
                  ) : null
                }
                title={versionTitle(version)}
              />
            );
          })}
        </ul>
        {live && versions.canUnpublish ? (
          <div className="mt-1 border-t border-dashboard-border pt-1">
            <button
              className="w-full rounded-md px-2.5 py-2 text-left text-sm text-dashboard-text-muted hover:bg-dashboard-text/5 hover:text-dashboard-text disabled:opacity-50"
              disabled={versions.busy}
              onClick={close(() => versions.unpublish())}
              type="button"
            >
              Unpublish
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function ChangeRow(props: {
  current: boolean;
  dot: ReactNode;
  meta: string;
  onSelect(): void;
  onShowMessage?: (() => void) | undefined;
  tag: ReactNode;
  title: string;
}) {
  return (
    <li
      className={cn(
        "group/change flex items-start rounded-md hover:bg-dashboard-text/5",
        props.current && "bg-dashboard-text/5",
      )}
    >
      <button
        aria-current={props.current ? "true" : undefined}
        className="flex min-w-0 flex-1 items-start gap-3 px-2.5 py-2 text-left"
        onClick={props.onSelect}
        type="button"
      >
        <span className="mt-1.5 flex">{props.dot}</span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm text-dashboard-text">
            {props.title}
          </span>
          <span className="mt-0.5 flex items-center gap-2 text-xs text-dashboard-text-muted">
            {props.meta}
            {props.tag}
          </span>
        </span>
        {props.current ? (
          <Check
            aria-hidden="true"
            className="mt-0.5 flex-none text-dashboard-text"
            size={15}
          />
        ) : null}
      </button>
      {props.onShowMessage ? (
        <button
          aria-label="Show the request in the Thread"
          className="mt-1 mr-1 grid size-7 flex-none place-items-center rounded-md text-dashboard-text-faint hover:bg-dashboard-text/10 hover:text-dashboard-text"
          onClick={props.onShowMessage}
          title="Show the request in the Thread"
          type="button"
        >
          <MessageSquare aria-hidden="true" size={14} />
        </button>
      ) : null}
    </li>
  );
}
