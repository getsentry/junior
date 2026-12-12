import { Check, History } from "lucide-react";
import { useState } from "react";

import { buttonVariants } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { cn } from "../styles";
import { formatRelativeTime } from "../time";
import type { ArtifactVersion, useArtifactVersions } from "./artifactVersions";

/** Name a version by its commit message, or its short commit when it has none. */
export function versionTitle(version: ArtifactVersion): string {
  return version.message ?? version.commitSha.slice(0, 7);
}

/** Pick which published version the panel shows, or unpublish the live one. */
export function ArtifactHistoryMenu(props: {
  onSelect(version: ArtifactVersion): void;
  shown: ArtifactVersion | undefined;
  versions: ReturnType<typeof useArtifactVersions>;
}) {
  const [open, setOpen] = useState(false);
  const { versions } = props;
  const live = versions.versions.some((version) => version.published);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        aria-label="History"
        className={buttonVariants({ size: "icon", variant: "ghost" })}
        title="History"
      >
        <History aria-hidden="true" size={15} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1">
        <p
          className="m-0 px-2.5 pt-2 pb-1 text-2xs font-semibold tracking-wide text-dashboard-text-faint uppercase"
          id="artifact-history"
        >
          History
        </p>
        <ul aria-labelledby="artifact-history" className="m-0 list-none p-0">
          {versions.versions.map((version) => {
            const shown = version.commitSha === props.shown?.commitSha;
            return (
              <li key={version.commitSha}>
                <button
                  aria-current={shown ? "true" : undefined}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left hover:bg-dashboard-text/5",
                    shown && "bg-dashboard-text/5",
                  )}
                  onClick={() => {
                    props.onSelect(version);
                    setOpen(false);
                  }}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 flex-none rounded-full",
                      version.published
                        ? "bg-emerald-400"
                        : "border border-dashboard-text-faint",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm text-dashboard-text">
                        {versionTitle(version)}
                      </span>
                      {version.published ? (
                        <span className="flex-none rounded-full bg-emerald-400/15 px-1.5 py-px text-2xs font-medium text-emerald-500">
                          Live
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-dashboard-text-muted">
                      {formatRelativeTime(version.createdAt)}
                    </span>
                  </span>
                  {shown ? (
                    <Check
                      aria-hidden="true"
                      className="flex-none text-dashboard-text"
                      size={15}
                    />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        {live && versions.canUnpublish ? (
          <div className="mt-1 border-t border-dashboard-border pt-1">
            <button
              className="w-full rounded-md px-2.5 py-2 text-left text-sm text-dashboard-text-muted hover:bg-dashboard-text/5 hover:text-dashboard-text disabled:opacity-50"
              disabled={versions.busy}
              onClick={() => {
                versions.unpublish();
                setOpen(false);
              }}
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
