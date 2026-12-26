import type {
  AutomationListItem,
  AutomationSummary,
} from "@sentry/junior/api/schema";
import { Link } from "react-router";

import { FormNotice } from "../../components/FormNotice";
import { StatusChip } from "../../components/StatusChip";
import { threadPath } from "../../threads/threadRoutes";
import { automationPath } from "../../format";
import { buttonVariants } from "../../components/ui/button";
import { cn } from "../../styles";
import { formatRelativeTime } from "../../time";
import { agentNamePossessive } from "../../agentName";

export function AutomationStateChip({
  automation,
}: {
  automation: AutomationListItem;
}) {
  const unavailable =
    automation.kind === "event" && automation.trigger.problems.length > 0;
  return (
    <span aria-label="Automation state" aria-live="polite" role="status">
      <StatusChip
        size="compact"
        tone={
          automation.status === "paused" || automation.status === "completed"
            ? "neutral"
            : automation.status === "blocked" || unavailable
              ? "warning"
              : "success"
        }
      >
        {automation.status === "active" && unavailable
          ? "Trigger unavailable"
          : automation.status}
      </StatusChip>
    </span>
  );
}

function automationProblem(automation: AutomationListItem) {
  if (
    automation.status === "blocked" ||
    (automation.status === "paused" && automation.statusReason)
  )
    return "fix";
  if (automation.kind === "event" && automation.trigger.problems.length > 0)
    return "trigger";
  if (
    automation.lastRunStatus === "failed" ||
    automation.lastRunStatus === "blocked"
  )
    return "last_run";
  return undefined;
}

export type AutomationProblemSummary = {
  action: { label: string; to: string };
  message: string;
  tone: "danger" | "warning";
};

export function automationProblemSummary(
  automation: AutomationListItem,
): AutomationProblemSummary | undefined {
  const problem = automationProblem(automation);
  if (!problem) return undefined;
  const runs = {
    label: "Open runs",
    to: automationPath(automation.id, "runs"),
  };
  const triggerProblem =
    automation.kind === "event" ? automation.trigger.problems[0] : undefined;
  const action = triggerProblem
    ? { label: "Change trigger", to: automationPath(automation.id, "edit") }
    : automation.lastThreadId
      ? {
          label: "Open last run",
          to: threadPath(automation.lastThreadId),
        }
      : runs;
  if (problem === "trigger") {
    return {
      action,
      message: triggerProblem ?? "Trigger unavailable",
      tone: "warning",
    };
  }
  if (problem === "fix") {
    return {
      action,
      message: automation.statusReason ?? `${automation.status} until fixed`,
      tone: "warning",
    };
  }
  return {
    action,
    message: `Last run ${automation.lastRunStatus}${
      automation.lastRunAt ? ` ${formatRelativeTime(automation.lastRunAt)}` : ""
    }`,
    tone: automation.lastRunStatus === "failed" ? "danger" : "warning",
  };
}

export function automationNeedsAttention(
  automation: AutomationListItem,
): boolean {
  return automationProblem(automation) !== undefined;
}

export function AutomationAttention({
  automation,
  editPath,
  lastRunError,
}: {
  automation: AutomationSummary;
  editPath: string;
  lastRunError?: string;
}) {
  const problem = automationProblem(automation);
  if (!problem) return null;
  const paused = automation.status === "paused";
  const triggerProblems =
    automation.kind === "event" ? automation.trigger.problems : [];
  const needsFix = problem === "fix";
  const unavailable = triggerProblems.length > 0;
  const failed = problem === "last_run";
  return (
    <FormNotice
      title={
        needsFix
          ? "Fix this before resuming"
          : unavailable
            ? "Trigger unavailable"
            : `Last run ${automation.lastRunStatus ?? "needs a look"}`
      }
    >
      {needsFix ? (
        <p className="m-0 break-words">
          {automation.statusReason ??
            "Check the last run to see what needs fixing."}{" "}
          {!automation.ownedByViewer && automation.credentialMode === "creator"
            ? `It uses accounts connected by ${automation.createdBy}. Ask them to resume it, or switch it to ${agentNamePossessive()} credentials first.`
            : null}
        </p>
      ) : null}
      {unavailable ? (
        <>
          <ul className="my-1 list-disc pl-5">
            {triggerProblems.map((problem) => (
              <li className="break-words" key={problem}>
                {problem}
              </li>
            ))}
          </ul>
          <p className="m-0">Edit the trigger, or enable its plugin again.</p>
        </>
      ) : null}
      {failed && !needsFix && !unavailable && lastRunError ? (
        <p className="m-0 mb-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-rose-300">
          {lastRunError}
        </p>
      ) : null}
      {failed && !needsFix && !unavailable ? (
        <p className="m-0">
          {automation.status === "active"
            ? "Future runs are still on."
            : paused
              ? "Review the last result before resuming."
              : "Review the last result for details."}
        </p>
      ) : null}
      {unavailable ? (
        <Link
          className={cn(buttonVariants({ variant: "default" }), "mt-3")}
          to={editPath}
        >
          Change trigger
        </Link>
      ) : automation.lastThreadId ? (
        <Link
          className={cn(buttonVariants({ variant: "default" }), "mt-3")}
          to={threadPath(automation.lastThreadId)}
        >
          Open last run
        </Link>
      ) : automation.totalRuns > 0 ? (
        <Link
          className={cn(buttonVariants({ variant: "default" }), "mt-3")}
          to={automationPath(automation.id, "runs")}
        >
          View run history
        </Link>
      ) : null}
    </FormNotice>
  );
}
