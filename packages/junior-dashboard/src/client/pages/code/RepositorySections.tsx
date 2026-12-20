import type { CodeRepositoryReport } from "@sentry/junior/api/schema";
import type { ReactNode } from "react";
import { Link } from "react-router";

import {
  selectTimeSeries,
  type TimeRangeDays,
} from "../../components/controls/TimeRangeSelector";
import { Card } from "../../components/layout/Card";
import { SectionHeader } from "../../components/layout/SectionHeader";
import { SectionTitle } from "../../components/layout/SectionTitle";
import { ThreadSidebarAnnotations } from "../../threads/ThreadMeta";
import { PrivateThreadIcon } from "../../threads/PrivateThreadIcon";
import {
  StatusIndicator,
  statusIndicatorState,
} from "../../threads/StatusIndicator";
import { threadPath } from "../../threads/threadRoutes";
import { threadDisplayTitle, slackLocationLabel } from "../../format";
import type { Thread } from "../../types";
import { formatRelativeTime } from "../../time";

export function RepositorySection(props: {
  children: ReactNode;
  title: string;
  viewAllTo?: string;
}) {
  return (
    <Card as="section" className="mb-0" variant="section">
      <SectionHeader
        actions={
          props.viewAllTo ? (
            <Link
              className="text-sm text-dashboard-text underline underline-offset-2"
              to={props.viewAllTo}
            >
              View all
            </Link>
          ) : undefined
        }
      >
        <SectionTitle>{props.title}</SectionTitle>
      </SectionHeader>
      {props.children}
    </Card>
  );
}

export function RecentThreadRow(props: { conversation: Thread }) {
  const conversation = props.conversation;
  const title = threadDisplayTitle(conversation);
  const location = slackLocationLabel(conversation, { includeId: false });
  const hasAnnotations = Boolean(conversation.sidebarAnnotations?.length);
  return (
    <div className="relative min-w-0 border-b border-dashboard-border-subtle px-4 py-3 transition-colors last:border-b-0 hover:bg-dashboard-fill-soft">
      <Link
        aria-label={`Open ${title}`}
        className="absolute inset-0 z-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dashboard-focus"
        to={threadPath(conversation.id)}
      />
      <div className="pointer-events-none relative z-[1] grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2">
        <span className="mt-1.5 grid size-3 shrink-0 place-items-center">
          <StatusIndicator
            className="size-3"
            state={statusIndicatorState(conversation)}
          />
        </span>
        <div className="min-w-0 truncate font-display text-sm text-dashboard-text">
          {title}
        </div>
        <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-xs text-dashboard-text-muted">
          {conversation.visibility === "private" ? <PrivateThreadIcon /> : null}
          {formatRelativeTime(
            conversation.lastMessageAt ?? conversation.lastSeenAt,
          )}
        </span>
        <div className="col-start-2 col-end-4 mt-1 flex h-4 min-w-0 items-center gap-1.5 font-mono text-xs text-dashboard-text-muted">
          {hasAnnotations ? (
            <ThreadSidebarAnnotations
              annotations={conversation.sidebarAnnotations}
            />
          ) : location ? (
            <span className="truncate">{location}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function codeActivity(
  data: Pick<
    CodeRepositoryReport,
    "activityDays" | "activityHours" | "activitySixHours"
  >,
  range: TimeRangeDays,
) {
  return selectTimeSeries({
    days: data.activityDays,
    hours: data.activityHours,
    sixHours: data.activitySixHours,
    range,
    emptySixHour: (date) => ({ closed: 0, created: 0, date, merged: 0 }),
  });
}
