import { useContext, useState } from "react";
import {
  isAgentUpdateEventType,
  isLegacyResultEventType,
  type ConversationChildAgent,
  type ConversationDetailReport,
  type ConversationReportStatus,
} from "@sentry/junior/api/schema";

import { DropdownMenuItem } from "../components/ui/dropdown-menu";
import { DisplayText } from "../display-text/DisplayText";
import { ArchiveChildDialog } from "./ArchiveChildDialog";
import { useArchiveConversation } from "./conversationArchive";
import {
  childAgentStatusLabel,
  useConversationChildAgents,
} from "./ConversationChildAgents";
import type { ConversationDrawerTarget } from "./ConversationDrawer";
import { conversationPath } from "./conversationRoutes";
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

/** Where a child Conversation stands, from its own run only. */
export type ChildState =
  | "needs_you"
  | "blocked"
  | "failed"
  | "running"
  | "watching"
  | "needs_input"
  | "stopped"
  | "done";

/**
 * Read where a child Conversation stands. An open ask for the viewer comes
 * first, then a run that is going, then how an earlier Turn ended. An
 * answer that the viewer has not read is not an ask, so it does not lead.
 * An archived child is done.
 */
export function childState(
  child: ConversationChildAgent,
  asksViewer: boolean,
): ChildState {
  if (child.archivedAt) return "done";
  const { lastResult, status, treeState } = child;
  if (asksViewer) return "needs_you";
  if (status === "working") return "running";
  if (status === "failed") return "failed";
  // It waits on someone else, such as a sign-in.
  if (status === "needs_input") return "needs_input";
  if (status === "idle" && lastResult === "blocked") return "blocked";
  // A nested child can still work after this child's own run ended.
  if (treeState === "working") return "running";
  if (child.watching) return "watching";
  return status === "stopped" ? "stopped" : "done";
}

/** Finished children hide behind "Show more". */
const FINISHED_STATES: ReadonlySet<ChildState> = new Set(["done", "stopped"]);

/**
 * Read why each child is blocked or failed from the parent's loaded Events:
 * the latest blocked or failed agent update that a child sent, by child
 * Conversation id.
 */
export function childUpdateReasons(
  events: ConversationDetailReport["events"] | undefined,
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

/** Name a child Conversation: a Thread's own title first, then its task. */
function childTitle(
  child: ConversationChildAgent,
  feedTitle: string | undefined,
): string {
  const kind = child.kind === "thread" ? "Thread" : "Task";
  if (child.redacted) return `Private ${kind.toLowerCase()}`;
  return feedTitle || child.title || child.name || kind;
}

// The status that each child state shows. Only an open ask from the child
// is amber, as the panel sorts it.
const CHILD_STATUSES: Partial<Record<ChildState, ConversationReportStatus>> = {
  failed: "failed",
  needs_you: "needs_input",
  running: "working",
};

/** Read a child's status indicator from its own run and its tree. */
function childIndicatorState(child: ConversationChildAgent, state: ChildState) {
  return statusIndicatorState({
    archivedAt: child.archivedAt,
    status: CHILD_STATUSES[state],
  });
}

/**
 * List the child Conversations of one Conversation, Threads and Tasks, by
 * their own state. A blocked or failed child names why. Finished and
 * archived children hide behind "Show more".
 */
export function ConversationAgents(props: {
  /** Children with an open ask that Needs you shows. */
  askingChildIds: ReadonlySet<string>;
  /** List every child, grouped by state. */
  all?: boolean;
  /** Open the full list. Overview links to it with a count. */
  onShowAll?: () => void;
  canEdit: boolean;
  conversationId: string;
  /** The parent's loaded Events, which hold each child's last update. */
  events: ConversationDetailReport["events"] | undefined;
  onOpenTask(target: ConversationDrawerTarget): void;
}) {
  const children =
    useConversationChildAgents(props.conversationId).data?.agents ?? [];
  const reasons = childUpdateReasons(props.events);
  const rows = children.map((child) => {
    const state = childState(
      child,
      props.askingChildIds.has(child.conversationId),
    );
    const row = (
      <ChildRow
        canEdit={props.canEdit}
        child={child}
        key={child.conversationId}
        onOpenTask={props.onOpenTask}
        reason={
          state === "blocked" || state === "failed"
            ? reasons.get(child.conversationId)
            : undefined
        }
        state={state}
      />
    );
    return { row, state };
  });
  // The children to look at lead, then running ones, then waiting ones.
  // `sort` is stable, so each state keeps the loaded order.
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
  child: ConversationChildAgent;
  onOpenTask(target: ConversationDrawerTarget): void;
  reason: string | undefined;
  state: ChildState;
}) {
  const { child } = props;
  const feedThread = useContext(FeedThreads).get(child.conversationId);
  const title = childTitle(child, feedThread?.displayTitle);
  // Archive checks the child's last activity, which only a feed Thread has.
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

/** A Thread opens its page. A Task opens its transcript beside this page. */
function childOpener(
  child: ConversationChildAgent,
  onOpenTask: (target: ConversationDrawerTarget) => void,
): { onClick(): void } | { to: string } {
  if (child.kind === "thread") {
    return { to: conversationPath(child.conversationId) };
  }
  return {
    onClick: () =>
      onOpenTask({
        conversationId: child.conversationId,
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

/**
 * Archive a child after a confirm. A Task, or an archived Thread, has no
 * feed row with its last activity, so it is archived or restored from its
 * own page.
 */
function ChildMenu(props: {
  child: ConversationChildAgent;
  lastSeenAt: string;
  title: string;
}) {
  const { child, lastSeenAt } = props;
  const archive = useArchiveConversation(child.conversationId);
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
