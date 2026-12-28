import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverDescription,
} from "../../../components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../../components/ui/tooltip";
import { Link } from "react-router";
import { CircleHelp, Pencil, Play, Trash2 } from "lucide-react";
import type { AutomationListItem } from "@sentry/junior/api/schema";
import { Button, buttonVariants } from "../../../components/ui/button";
import { StableLabel } from "../../../components/ui/stable-label";
import { FormNotice } from "../../../components/FormNotice";
import { DashboardApiError } from "../../../http";
import { useAutomationLifecycle } from "../../../pages/automations/useAutomationLifecycle";
import { useRunAutomationNow } from "../../../pages/automations/useRunAutomationNow";

export function AutomationActions({
  automation,
  editPath,
  editVariant,
  onDelete,
}: {
  automation: AutomationListItem;
  editPath: string;
  editVariant: "default" | "outline";
  onDelete(source: HTMLButtonElement): void;
}) {
  const completed = automation.status === "completed";
  const paused = automation.status === "paused";
  const blocked = automation.status === "blocked";
  const canPause = !completed;
  const action = paused || blocked ? "resume" : "pause";
  const canRunNow =
    automation.kind === "scheduled" &&
    automation.status === "active" &&
    (automation.ownedByViewer || automation.credentialMode === "system");
  const lifecycle = useAutomationLifecycle(automation, action);
  const runNow = useRunAutomationNow(automation.id);
  const pending = lifecycle.isPending || runNow.isPending;
  const error = lifecycle.error ?? runNow.error;
  return (
    <div className="grid min-w-0 justify-items-stretch gap-3 md:justify-items-end">
      <div
        aria-label="Automation actions"
        className="flex flex-wrap items-center gap-2"
        role="group"
      >
        {completed ? null : (
          <Link
            className={buttonVariants({ variant: editVariant })}
            to={editPath}
          >
            <Pencil aria-hidden="true" size={14} />
            Edit automation
          </Link>
        )}
        {canRunNow ? (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              lifecycle.reset();
              runNow.mutate();
            }}
          >
            <Play aria-hidden="true" size={14} />
            <StableLabel labels={["Queuing…", "Run now"]}>
              {runNow.isPending ? "Queuing…" : "Run now"}
            </StableLabel>
          </Button>
        ) : null}
        {canPause ? (
          <>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                runNow.reset();
                lifecycle.mutate();
              }}
            >
              <StableLabel labels={["Updating…", "Pause", "Resume"]}>
                {lifecycle.isPending
                  ? "Updating…"
                  : action === "pause"
                    ? "Pause"
                    : "Resume"}
              </StableLabel>
            </Button>
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    variant="ghost"
                    aria-label="About pausing"
                    size="icon"
                  />
                }
              >
                <CircleHelp aria-hidden="true" size={16} />
              </PopoverTrigger>
              <PopoverContent
                side="bottom"
                align="end"
                aria-label="About pausing"
              >
                <PopoverDescription>
                  Pausing stops new runs. Work already queued or running may
                  finish. Resuming skips missed runs and waits for the next
                  scheduled time or new event.
                  {paused && automation.statusReason
                    ? " Removing the pause keeps the block until you fix it and resume again."
                    : ""}
                </PopoverDescription>
              </PopoverContent>
            </Popover>
          </>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                focusableWhenDisabled
                aria-label="Delete automation"
                size="icon"
                variant="destructive"
                onClick={(event) => onDelete(event.currentTarget)}
                disabled={pending}
              >
                <Trash2 aria-hidden="true" size={16} />
              </Button>
            }
          />
          <TooltipContent size="compact">Delete automation</TooltipContent>
        </Tooltip>
      </div>
      {error ? (
        <div className="max-w-sm">
          <FormNotice
            tone="error"
            title={
              runNow.error
                ? "Could not run this automation."
                : "Could not update this automation."
            }
          >
            {error instanceof DashboardApiError
              ? (error.apiError ?? "Try again.")
              : error.message}
          </FormNotice>
        </div>
      ) : null}
    </div>
  );
}
