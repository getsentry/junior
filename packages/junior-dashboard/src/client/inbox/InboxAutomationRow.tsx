import { ArrowUpRight, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { AutomationListItem } from "@sentry/junior/api/schema";

import { useAutomationData, useAutomationExecutionsData } from "../api";
import { FormNotice } from "../components/FormNotice";
import { useThreadDensity } from "../threads/threadDensity";
import { Button } from "../components/ui/button";
import { StableLabel } from "../components/ui/stable-label";
import { threadPath } from "../threads/threadRoutes";
import { automationPath } from "../format";
import { DashboardApiError } from "../http";
import { useAutomationLifecycle } from "../pages/automations/useAutomationLifecycle";
import { ToggleSheet } from "../components/BottomSheet";
import { useMobileLayout } from "../layoutMedia";
import { cn } from "../styles";
import {
  INBOX_ROW_DETAIL_CLASS,
  INBOX_ROW_META_CLASS,
  inboxCardClass,
  inboxHeadGridClass,
} from "./inboxRowStyles";
import { automationAttentionGroup } from "./inboxModel";
import { formatRelativeTime } from "../time";
import { fadeTextClass } from "../textFade";

const LAST_RUN_LABELS = {
  blocked: "blocked",
  completed: "completed",
  failed: "failed",
  stopped: "stopped",
} as const;

function lastRunLine(automation: AutomationListItem): string | undefined {
  if (!automation.lastRunStatus)
    return automation.lastRunAt
      ? `Ran ${formatRelativeTime(automation.lastRunAt)}`
      : undefined;
  const when = automation.lastRunAt
    ? ` ${formatRelativeTime(automation.lastRunAt)}`
    : "";
  return `Last run ${LAST_RUN_LABELS[automation.lastRunStatus]}${when}`;
}

function attentionStatus(automation: AutomationListItem): string {
  const reason = automationAttentionGroup(automation);
  return reason === "Last run failed or blocked"
    ? (lastRunLine(automation) ?? reason)
    : reason;
}

export function InboxAutomationRow(props: {
  automation: AutomationListItem;
  expanded: boolean;
  rowKey: string;
  onToggle(): void;
  children?: ReactNode;
}) {
  const { automation } = props;
  const [density] = useThreadDensity();
  const comfortable = density === "comfortable";
  const status = attentionStatus(automation);
  const detail = attentionDetail(automation);
  const regionId = `inbox-automation-${automation.id}`;
  const mobile = useMobileLayout();
  const expanded = props.expanded && !mobile;
  const attention = (
    <div
      aria-label={`${automation.title}: attention`}
      className={cn(
        mobile ? "grid min-w-0 p-4" : INBOX_ROW_DETAIL_CLASS,
        "gap-3 font-sans text-sm",
      )}
      id={regionId}
      role="region"
    >
      <AutomationAttentionDetails automation={automation}>
        {props.children}
      </AutomationAttentionDetails>
    </div>
  );
  return (
    <li
      className={inboxCardClass(expanded)}
      data-expanded={expanded || undefined}
    >
      <button
        aria-controls={regionId}
        aria-expanded={expanded}
        className={cn(
          inboxHeadGridClass(),
          "w-full cursor-pointer border-0 bg-transparent pb-3 text-left font-sans text-inherit transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-dashboard-focus",
          expanded && "rounded-b-none hover:bg-dashboard-fill-hover",
        )}
        data-inbox-row={props.rowKey}
        onClick={props.onToggle}
        type="button"
      >
        <TriangleAlert
          aria-hidden="true"
          className="col-start-1 row-start-1 mt-[0.25rem] size-3.5 justify-self-center text-amber-400 light:text-amber-700"
          data-inbox-slot="dot"
        />
        <span
          className="col-start-2 row-start-1 grid min-w-0 gap-1"
          data-inbox-slot="title"
        >
          <span
            className={cn(
              fadeTextClass,
              "font-display text-base font-medium leading-snug text-dashboard-text",
            )}
          >
            {automation.title}
          </span>
          {comfortable ? null : (
            <AttentionStatus detail={detail} status={status} />
          )}
        </span>
        {comfortable ? (
          <span
            className="col-span-2 col-start-2 row-start-2 min-w-0"
            data-inbox-slot="summary"
          >
            <AttentionStatus detail={detail} status={status} />
          </span>
        ) : null}
        <span className={INBOX_ROW_META_CLASS} data-inbox-slot="meta">
          Automation
        </span>
      </button>
      {mobile ? (
        <ToggleSheet
          label={automation.title}
          onDismiss={props.onToggle}
          open={props.expanded}
          size="content"
        >
          {attention}
        </ToggleSheet>
      ) : expanded ? (
        attention
      ) : null}
    </li>
  );
}

export function AutomationAlertDetails(props: { automationId: string }) {
  const automation = useAutomationData(true, props.automationId).data;
  return automation ? (
    <AutomationAttentionDetails automation={automation} />
  ) : null;
}

function AutomationAttentionDetails(props: {
  automation: AutomationListItem;
  children?: ReactNode;
}) {
  const { automation } = props;
  const problems =
    automation.kind === "event" ? automation.trigger.problems : [];
  const lastRun = lastRunLine(automation);
  const why = useLastRunError(automation, !attentionDetail(automation));
  const resume = useAutomationLifecycle(automation, "resume");
  return (
    <>
      <dl className="m-0 grid gap-1.5">
        {why ? (
          <div className="flex min-w-0 gap-2">
            <dt className="w-20 shrink-0 text-dashboard-text-muted">Why</dt>
            <dd className="m-0 min-w-0 text-dashboard-text">{why}</dd>
          </div>
        ) : null}
        {problems.slice(automation.statusReason ? 0 : 1).map((problem) => (
          <div className="flex min-w-0 gap-2" key={problem}>
            <dt className="w-20 shrink-0 text-dashboard-text-muted">Trigger</dt>
            <dd className="m-0 min-w-0 text-dashboard-text">{problem}</dd>
          </div>
        ))}
        <div className="flex min-w-0 gap-2">
          <dt className="w-20 shrink-0 text-dashboard-text-muted">Last run</dt>
          <dd className="m-0 min-w-0 text-dashboard-text">
            {lastRun ?? "No runs yet"}
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {automation.status === "blocked" ? (
          <Button
            disabled={resume.isPending}
            onClick={() => resume.mutate()}
            variant="outline"
          >
            <StableLabel labels={["Resuming…", "Resume"]}>
              {resume.isPending ? "Resuming…" : "Resume"}
            </StableLabel>
          </Button>
        ) : null}
        {automation.lastThreadId ? (
          <Link
            className="inline-flex items-center gap-1.5 text-sm font-medium text-dashboard-text no-underline hover:underline"
            to={threadPath(automation.lastThreadId)}
          >
            Open last run
            <ArrowUpRight aria-hidden="true" size={14} />
          </Link>
        ) : null}
        <Link
          className="ml-auto inline-flex items-center gap-1.5 text-sm font-medium text-dashboard-text no-underline hover:underline"
          to={automationPath(automation.id, "edit")}
        >
          Open editor
          <ArrowUpRight aria-hidden="true" size={14} />
        </Link>
        {props.children}
      </div>
      {resume.error ? (
        <FormNotice tone="error" title="Could not resume this automation.">
          {resume.error instanceof DashboardApiError
            ? (resume.error.apiError ?? "Try again.")
            : resume.error.message}
        </FormNotice>
      ) : null}
    </>
  );
}

function attentionDetail(automation: AutomationListItem): string | undefined {
  return (
    automation.statusReason ??
    (automation.kind === "event" ? automation.trigger.problems[0] : undefined)
  );
}

function useLastRunError(
  automation: AutomationListItem,
  enabled: boolean,
): string | undefined {
  const failed =
    automation.lastRunStatus === "failed" ||
    automation.lastRunStatus === "blocked";
  const latest = useAutomationExecutionsData(enabled && failed, automation.id)
    .data?.executions[0];
  return enabled && latest && latest.status !== "completed"
    ? latest.error
    : undefined;
}

function AttentionStatus(props: { detail?: string; status: string }) {
  return (
    <span className="line-clamp-3 min-w-0 text-xs leading-snug text-dashboard-text-muted">
      <span className="font-medium text-amber-400 light:text-amber-700">
        {props.status}
      </span>
      {props.detail ? ` · ${props.detail}` : null}
    </span>
  );
}
