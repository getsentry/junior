import { Archive, ChevronRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { memo, useState } from "react";
import { Link } from "react-router";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { threadDisplayTitle } from "../format";
import { cn, dashboardDisclosureChevronClass } from "../styles";
import type { Thread } from "../types";
import { ArchiveChildDialog } from "./ArchiveChildDialog";
import { useArchiveThread } from "./threadArchive";
import { prefetchThreadDetail, usePrefetchThread } from "./threadPrefetch";
import { threadPath } from "./threadRoutes";
import { threadDetailQueryKey, type ThreadSnapshot } from "./queries";
import {
  ROW_ACTION_BUTTON_CLASS,
  ROW_ACTIONS_FADE_CLASS,
  ROW_ACTIONS_REVEAL_CLASS,
} from "./sidebarRowActions";
import { StatusIndicator, statusIndicatorState } from "./StatusIndicator";
import { formatCompactAge } from "../time";
import { threadTurnIsActive } from "./turnActivity";

const DEPTH_INDENT = ["pl-7", "pl-11", "pl-15"];
const ROW_GRID = "grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-3 pr-2";
const TOGGLE_GRID = "grid-cols-[1rem_minmax(0,1fr)] gap-x-3 pr-2";

export const ThreadSidebarChildRow = memo(
  function ConversationSidebarThreadRow(props: {
    conversation: Thread;
    depth: number;
    onArchiveError(conversation: Thread, wasArchiving: boolean): void;
    onArchived(conversation: Thread): void;
    onRowAction?(): void;
    selected: boolean;
  }) {
    const prefetch = usePrefetchThread(props.conversation.id);
    const archive = useArchiveThread(props.conversation.id, {
      onError: () => props.onArchiveError(props.conversation, true),
      onSuccess: (archivedAt) => {
        if (archivedAt) props.onArchived(props.conversation);
      },
    });
    const queryClient = useQueryClient();
    const [confirmArchive, setConfirmArchive] = useState<{
      hasChildren: boolean;
    }>();
    const openArchiveConfirm = async () => {
      await prefetchThreadDetail(queryClient, props.conversation.id);
      const detail = queryClient.getQueryData<ThreadSnapshot>(
        threadDetailQueryKey(props.conversation.id),
      );
      setConfirmArchive({
        hasChildren: detail
          ? Boolean(detail.childAgentTotals?.count)
          : Boolean(props.conversation.threads?.length),
      });
    };
    const title = threadDisplayTitle(props.conversation);
    const participant = props.conversation.isParticipant;
    return (
      <div
        className={cn(
          "group relative min-w-0 rounded-lg transition-colors [--row-actions-width:2.25rem] hover:bg-dashboard-fill-hover",
          props.selected && "bg-dashboard-surface-active",
        )}
      >
        <Link
          {...prefetch}
          aria-current={props.selected ? "page" : undefined}
          className={cn(
            "grid min-w-0 items-center rounded-lg py-1 text-inherit no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
            ROW_GRID,
            DEPTH_INDENT[Math.min(props.depth, DEPTH_INDENT.length - 1)],
            participant && `max-sm:pr-10 ${ROW_ACTIONS_FADE_CLASS}`,
          )}
          to={threadPath(props.conversation.id)}
        >
          <StatusIndicator state={statusIndicatorState(props.conversation)} />
          <span
            className={cn(
              "min-w-0 truncate font-sans text-sm leading-snug",
              props.selected
                ? "font-medium text-dashboard-text"
                : "text-dashboard-text-muted",
            )}
          >
            {title}
          </span>
          {threadTurnIsActive(props.conversation) ? null : (
            <span
              className={cn(
                "font-sans text-xs tabular-nums text-dashboard-text-faint",
                participant &&
                  "sm:group-hover:invisible sm:group-focus-within:invisible",
              )}
            >
              {formatCompactAge(props.conversation.lastSeenAt)}
            </span>
          )}
        </Link>
        {participant ? (
          <div
            className={cn(
              "absolute inset-y-0 right-1.5 items-center",
              ROW_ACTIONS_REVEAL_CLASS,
            )}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    aria-label={`Archive ${title}`}
                    className={ROW_ACTION_BUTTON_CLASS}
                    disabled={archive.isPending}
                    onClick={() => void openArchiveConfirm()}
                    type="button"
                  >
                    <Archive aria-hidden="true" size={14} />
                  </button>
                }
              />
              <TooltipContent size="compact">Archive</TooltipContent>
            </Tooltip>
          </div>
        ) : null}
        {confirmArchive ? (
          <ArchiveChildDialog
            hasChildren={confirmArchive.hasChildren}
            onClose={() => setConfirmArchive(undefined)}
            onConfirm={() => {
              setConfirmArchive(undefined);
              props.onRowAction?.();
              archive.mutate({
                archived: true,
                lastSeenAt: props.conversation.lastSeenAt,
              });
            }}
          />
        ) : null}
      </div>
    );
  },
);

export function ThreadSidebarChildToggle(props: {
  expanded: boolean;
  hiddenCount: number;
  onToggle(): void;
}) {
  return (
    <button
      aria-expanded={props.expanded}
      className={cn(
        "group grid min-w-0 cursor-pointer items-center rounded-lg py-1 text-left font-sans text-xs text-dashboard-text-faint transition-colors hover:bg-dashboard-fill-hover hover:text-dashboard-text-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
        TOGGLE_GRID,
        DEPTH_INDENT[0],
      )}
      onClick={props.onToggle}
      type="button"
    >
      <ChevronRight
        aria-hidden="true"
        className={dashboardDisclosureChevronClass}
      />
      {props.expanded ? "Show fewer" : `Show ${props.hiddenCount} more`}
    </button>
  );
}

export function ThreadSidebarChildrenOmitted(props: { count: number }) {
  return (
    <p
      className={cn(
        "grid min-w-0 py-1 font-sans text-xs text-dashboard-text-faint",
        TOGGLE_GRID,
        DEPTH_INDENT[0],
      )}
    >
      <span className="col-start-2">+{props.count} more</span>
    </p>
  );
}
