import { useContext } from "react";
import { Link } from "react-router";

import { Collapsible, CollapsibleContent } from "../components/ui/collapsible";
import { formatMessageTimestamp } from "../time";
import type { TranscriptViewSubagentPart } from "../types";
import { FeedThreads } from "./feedThreads";
import { StatusIndicator, statusIndicatorState } from "./StatusIndicator";
import { usePrefetchThread } from "./threadPrefetch";
import { threadPath } from "./threadRoutes";
import { useTranscriptRowOpen } from "./TranscriptRows";
import { TranscriptSummaryTrigger } from "./TranscriptSummary";
import { HighlightText, useTranscriptSearch } from "./transcriptSearch";

export function TranscriptThreadStartView(props: {
  openKey: string;
  part: TranscriptViewSubagentPart;
  replyCard: boolean;
  timestamp?: number | undefined;
}) {
  const { active: searchActive } = useTranscriptSearch();
  const [open, setOpen] = useTranscriptRowOpen(props.openKey, !props.replyCard);
  const id = props.part.childThreadId;
  const thread = useContext(FeedThreads).get(id);
  const prefetch = usePrefetchThread(id);
  const title =
    thread?.displayTitle ?? props.part.title ?? props.part.task ?? "Thread";
  return (
    <Collapsible
      className="min-w-0 font-sans text-xs"
      disabled={searchActive}
      onOpenChange={setOpen}
      open={searchActive || open}
    >
      <TranscriptSummaryTrigger flush className="block">
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 max-md:grid-cols-[minmax(0,1fr)]">
          <span className="flex min-h-6 min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm leading-6 text-dashboard-text-muted">
              Started{" "}
              <span className="font-medium text-dashboard-text">
                <HighlightText text={title} />
              </span>
            </span>
            {props.replyCard ? null : (
              <StatusIndicator
                state={thread ? statusIndicatorState(thread) : undefined}
              />
            )}
          </span>
          <span className="text-xs leading-6 tabular-nums text-dashboard-text-muted max-md:hidden">
            {formatMessageTimestamp(props.timestamp)}
          </span>
        </span>
      </TranscriptSummaryTrigger>
      <CollapsibleContent hiddenUntilFound>
        <div className="grid min-w-0 gap-2 pt-2">
          {props.part.task ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-dashboard-border bg-dashboard-surface-panel px-3 py-2 font-sans text-xs leading-relaxed text-dashboard-text-muted">
              <HighlightText text={props.part.task} />
            </pre>
          ) : null}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-dashboard-text-muted">
            <span className="tabular-nums">
              {formatMessageTimestamp(props.timestamp, true)}
            </span>
            {props.part.agentName ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{props.part.agentName}</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <Link
              {...prefetch}
              aria-label={`Open Thread ${title}`}
              className="font-medium text-dashboard-text underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
              to={threadPath(id)}
            >
              Open Thread
            </Link>
          </span>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
