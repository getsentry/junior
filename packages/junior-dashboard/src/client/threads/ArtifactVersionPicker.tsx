import { Check, ChevronDown, History } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button, buttonVariants } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { cn } from "../styles";
import { formatRelativeTime } from "../time";
import type { ArtifactVersion, useArtifactVersions } from "./artifactVersions";

function versionTitle(version: ArtifactVersion): string {
  return version.message ?? version.commitSha.slice(0, 7);
}

function VersionDot(props: { kind: "changes" | "live" | "saved" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 flex-none rounded-full",
        props.kind === "changes" && "border-2 border-dashboard-needs-you",
        props.kind === "live" && "bg-emerald-400",
        props.kind === "saved" && "border border-dashboard-text-faint",
      )}
    />
  );
}

/**
 * Pick what the panel shows, the unpublished changes or a saved version,
 * and publish or unpublish it.
 */
export function ArtifactVersionPicker(props: {
  onSelect(version: ArtifactVersion | undefined): void;
  selected: ArtifactVersion | undefined;
  versions: ReturnType<typeof useArtifactVersions>;
}) {
  const [open, setOpen] = useState(false);
  const { selected, versions } = props;
  const live = selected?.published === true;
  const pick = (version: ArtifactVersion | undefined) => {
    props.onSelect(version);
    setOpen(false);
  };
  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          className={buttonVariants({
            variant: "ghost",
            className: "h-8 min-w-0 gap-1.5 px-2.5",
          })}
        >
          {!selected ? (
            <VersionDot kind="changes" />
          ) : live ? (
            <VersionDot kind="live" />
          ) : (
            <History
              aria-hidden="true"
              className="flex-none text-dashboard-text-muted"
              size={14}
            />
          )}
          <span className="max-w-48 truncate leading-normal">
            {!selected
              ? "Unpublished changes"
              : live
                ? "Live"
                : versionTitle(selected)}
          </span>
          <ChevronDown aria-hidden="true" className="flex-none" size={14} />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-96 p-1">
          {/* Unpublished changes are a draft, not a version, so they sit
          apart from the list. */}
          <VersionRow
            checked={!selected}
            className="mb-1 border border-dashed border-dashboard-needs-you/45 bg-dashboard-needs-you/5 hover:bg-dashboard-needs-you/10"
            dot={<VersionDot kind="changes" />}
            meta="Only people in this thread can see them"
            onClick={() => pick(undefined)}
            title="Unpublished changes"
          />
          {versions.versions.length > 0 ? (
            <>
              <p
                className="m-0 border-t border-dashboard-border px-2.5 pt-2.5 pb-1 text-2xs font-semibold tracking-wide text-dashboard-text-faint uppercase"
                id="artifact-published-versions"
              >
                Published versions
              </p>
              <ul
                aria-labelledby="artifact-published-versions"
                className="m-0 list-none p-0"
              >
                {versions.versions.map((version) => (
                  <li key={version.commitSha}>
                    <VersionRow
                      checked={version.commitSha === selected?.commitSha}
                      dot={
                        <VersionDot
                          kind={version.published ? "live" : "saved"}
                        />
                      }
                      live={version.published}
                      meta={formatRelativeTime(version.createdAt)}
                      onClick={() => pick(version)}
                      title={versionTitle(version)}
                    />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </PopoverContent>
      </Popover>
      {live ? (
        versions.canUnpublish ? (
          <Button
            className="h-8 px-3"
            disabled={versions.busy}
            onClick={versions.unpublish}
            variant="outline"
          >
            Unpublish
          </Button>
        ) : null
      ) : (
        <Button
          className="h-8 px-3"
          disabled={versions.busy}
          variant={selected ? "outline" : "default"}
          onClick={() =>
            selected
              ? versions.publish(selected.commitSha)
              : void versions.publishChanges()
          }
        >
          {versions.busy
            ? "Publishing…"
            : selected
              ? "Publish this version"
              : "Publish"}
        </Button>
      )}
    </>
  );
}

function VersionRow(props: {
  checked: boolean;
  className?: string;
  dot: ReactNode;
  live?: boolean;
  meta: ReactNode;
  onClick(): void;
  title: string;
}) {
  return (
    <button
      aria-current={props.checked ? "true" : undefined}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left hover:bg-dashboard-text/5",
        props.checked && !props.className && "bg-dashboard-text/5",
        props.className,
      )}
      onClick={props.onClick}
      type="button"
    >
      {props.dot}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm text-dashboard-text">
            {props.title}
          </span>
          {props.live ? (
            <span className="flex-none rounded-full bg-emerald-400/15 px-1.5 py-px text-2xs font-medium text-emerald-500">
              Live
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-xs text-dashboard-text-muted">
          {props.meta}
        </span>
      </span>
      {props.checked ? (
        <Check
          aria-hidden="true"
          className="flex-none text-dashboard-text"
          size={15}
        />
      ) : null}
    </button>
  );
}
