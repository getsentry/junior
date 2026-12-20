import { useContext, useState } from "react";
import {
  isAgentUpdateEventType,
  isLegacyResultEventType,
  type ThreadChildAgent,
  type ThreadDetailReport,
  type ThreadReportStatus,
} from "@sentry/junior/api/schema";

import { DropdownMenuItem } from "../components/ui/dropdown-menu";
import { DisplayText } from "../display-text/DisplayText";
import { ArchiveChildDialog } from "./ArchiveChildDialog";
import { useArchiveThread } from "./threadArchive";
import {
  childAgentStatusLabel,
  useThreadChildAgents,
} from "./ThreadChildAgents";
import type { ThreadDrawerTarget } from "./ThreadDrawer";
import { threadPath } from "./threadRoutes";
import {
  DetailsRow,
  DetailsRowLine,
  DetailsRowMenu,
  DetailsGroups,
  DetailsSection,
} from "./DetailsList";
import { FeedThreads } from "./feedThreads";
import { DoneCheck } from "./DoneCheck";
import { StatusIndicator, statusIndicatorState } from "./StatusIndicator";

export type ChildState =
  | "needs_you"
  | "blocked"
  | "failed"
  | "running"
  | "watching"
  | "needs_input"
  | "stopped"
  | "done";

export function childState(
  child: ThreadChildAgent,
  asksViewer: boolean,
): ChildState {
  if (child.archivedAt) return "done";
  const { lastResult, status, treeState } = child;
  if (asksViewer) return "needs_you";
  if (status === "working") return "running";
  if (status === "failed") return "failed";
  if (status === "needs_input") return "needs_input";
  if (status === "idle" && lastResult === "blocked") return "blocked";
  if (treeState === "working") return "running";
  if (child.watching) return "watching";
  return status === "stopped" ? "stopped" : "done";
}

const FINISHED_STATES: ReadonlySet<ChildState> = new Set(["done", "stopped"]);

export function childUpdateReasons(
  events: ThreadDetailReport["events"] | undefined,
): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const { data } of events ?? []) {
    if (
      data.type === "message" &&
      data.role === "user" &&
      data.eventType !== undefined &&
      (isLegacyResultEventType(data.eventType) ||
        (isAgentUpdateEventType(data.eventType) &&
          data.eventWatchId === undefined)) &&
      (data.eventStatus === "blocked" || data.eventStatus === "failed") &&
      data.eventIdentifier &&
      data.text
    ) {
      reasons.set(data.eventIdentifier, data.text);
    }
  }
  return reasons;
}

export function childTitle(
  child: ThreadChildAgent,
  feedTitle: string | undefined,
): string {
  const kind = child.kind === "thread" ? "Thread" : "Task";
  if (child.redacted) return `Private ${kind.toLowerCase()}`;
  return feedTitle || child.title || child.name || kind;
}

const CHILD_STATUSES: Partial<Record<ChildState, ThreadReportStatus>> = {
  failed: "failed",
  needs_you: "needs_input",
  running: "working",
};

function childIndicatorState(child: ThreadChildAgent, state: ChildState) {
  return statusIndicatorState({
    archivedAt: child.archivedAt,
    status: CHILD_STATUSES[state],
  });
}

export function ThreadAgents(props: {
  askingChildIds: ReadonlySet<string>;
  all?: boolean;
  onShowAll?: () => void;
  canEdit: boolean;
  threadId: string;
  events: ThreadDetailReport["events"] | undefined;
  onOpenTask(target: ThreadDrawerTarget): void;
}) {
  const children = useThreadChildAgents(props.threadId).data?.agents ?? [];
  const reasons = childUpdateReasons(props.events);
  const rows = children.map((child) => {
    const state = childState(child, props.askingChildIds.has(child.threadId));
    const row = (
      <ChildRow
        canEdit={props.canEdit}
        child={child}
        key={child.threadId}
        onOpenTask={props.onOpenTask}
        reason={
          state === "blocked" || state === "failed"
            ? reasons.get(child.threadId)
            : undefined
        }
        state={state}
      />
    );
    return { row, state };
  });
  const rank = (state: ChildState) =>
    state === "needs_you" || state === "blocked" || state === "failed"
      ? 0
      : state === "running"
        ? 1
        : 2;
  const open = rows
    .filter((item) => !FINISHED_STATES.has(item.state))
    .sort((left, right) => rank(left.state) - rank(right.state));
  if (props.all) {
    const group = (states: readonly ChildState[]) =>
      rows
        .filter((item) => states.includes(item.state))
        .map((item) => item.row);
    return (
      <DetailsGroups
        groups={[
          {
            label: "Needs attention",
            rows: group(["needs_you", "blocked", "failed"]),
          },
          { label: "Running", rows: group(["running"]) },
          { label: "Waiting", rows: group(["watching", "needs_input"]) },
          { label: "Finished", rows: group(["done", "stopped"]) },
        ]}
      />
    );
  }
  return (
    <DetailsSection
      hidden={rows.length - open.length}
      onShowAll={props.onShowAll}
      rows={open.map((item) => item.row)}
      title="Agents"
    />
  );
}

function ChildRow(props: {
  canEdit: boolean;
  child: ThreadChildAgent;
  onOpenTask(target: ThreadDrawerTarget): void;
  reason: string | undefined;
  state: ChildState;
}) {
  const { child } = props;
  const feedThread = useContext(FeedThreads).get(child.threadId);
  const title = childTitle(child, feedThread?.displayTitle);
  const lastSeenAt = feedThread?.lastSeenAt;
  const menu =
    props.canEdit && !child.redacted && lastSeenAt ? (
      <ChildMenu child={child} lastSeenAt={lastSeenAt} title={title} />
    ) : null;
  return (
    <DetailsRow
      icon={
        props.state === "done" ? (
          <DoneCheck
            aria-label="Done"
            className="size-4 text-dashboard-text-muted"
            role="img"
          />
        ) : (
          <StatusIndicator
            className="size-4"
            state={childIndicatorState(child, props.state)}
          />
        )
      }
      menu={menu}
      title={title}
      {...childOpener(child, props.onOpenTask)}
    >
      {props.reason ? (
        <DetailsRowLine>
          <DisplayText inline text={props.reason} />
        </DetailsRowLine>
      ) : null}
    </DetailsRow>
  );
}

export function childOpener(
  child: ThreadChildAgent,
  onOpenTask: (target: ThreadDrawerTarget) => void,
): { onClick(): void } | { to: string } {
  if (child.kind === "thread") {
    return { to: threadPath(child.threadId) };
  }
  return {
    onClick: () =>
      onOpenTask({
        threadId: child.threadId,
        ...(child.redacted
          ? undefined
          : {
              ...(child.name ? { agentName: child.name } : undefined),
              label: child.title ?? child.name,
            }),
        status: childAgentStatusLabel(child),
      }),
  };
}

function ChildMenu(props: {
  child: ThreadChildAgent;
  lastSeenAt: string;
  title: string;
}) {
  const { child, lastSeenAt } = props;
  const archive = useArchiveThread(child.threadId);
  const [confirmArchive, setConfirmArchive] = useState(false);
  return (
    <>
      <DetailsRowMenu
        disabled={archive.isPending}
        label={`Change ${props.title}`}
      >
        <DropdownMenuItem onClick={() => setConfirmArchive(true)}>
          Archive
        </DropdownMenuItem>
      </DetailsRowMenu>
      {confirmArchive ? (
        <ArchiveChildDialog
          hasChildren={Boolean(child.childAgentTotals?.count)}
          onClose={() => setConfirmArchive(false)}
          onConfirm={() => {
            setConfirmArchive(false);
            archive.mutate({ archived: true, lastSeenAt });
          }}
        />
      ) : null}
    </>
  );
}
