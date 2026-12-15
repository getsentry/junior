import { ArrowUpRight, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { RowDismissButton } from "./RowDismissButton";
import { RowDoneButton, RowSnoozeButton } from "./RowSnoozeDismiss";
import type { EventSnooze } from "./snoozeChoices";
import { onLinkOpen } from "./rowClick";

export type InboxCardActions = {
  eventSnooze?: EventSnooze | undefined;
  onDismiss?(): void;
  onDone?(): void;
  onSnooze?(untilMs: number): void;
  onSnoozeMenu(open: boolean): void;
  snoozeMenuOpen: boolean;
};

export const ROW_ACTION_BUTTON_CLASS =
  "grid size-7 cursor-pointer place-items-center rounded-md bg-dashboard-surface-raised text-dashboard-text-muted transition hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-dashboard-focus disabled:cursor-not-allowed";

export function RowActionButton(props: {
  disabled: boolean;
  icon: ReactNode;
  label: string;
  onClick(): void;
  pressed?: boolean;
  tooltip: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={props.label}
            aria-pressed={props.pressed}
            className={ROW_ACTION_BUTTON_CLASS}
            disabled={props.disabled}
            onClick={props.onClick}
            type="button"
          >
            {props.icon}
          </button>
        }
      />
      <TooltipContent size="compact">{props.tooltip}</TooltipContent>
    </Tooltip>
  );
}

export function RowQuickActions(props: {
  actions: InboxCardActions;
  expanded: boolean;
  main?: ReactNode;
  onExpand(): void;
}) {
  const { actions } = props;
  if (props.expanded) return null;
  return (
    <>
      {actions.onDismiss ? (
        <RowDismissButton look="icon" onClick={actions.onDismiss} />
      ) : null}
      {actions.onSnooze ? (
        <RowSnoozeButton
          eventSnooze={actions.eventSnooze}
          look="icon"
          onOpenChange={actions.onSnoozeMenu}
          onSnooze={actions.onSnooze}
          open={actions.snoozeMenuOpen}
        />
      ) : null}
      {props.main ??
        (actions.onDone ? (
          <RowDoneButton look="icon" onClick={actions.onDone} />
        ) : (
          <RowActionButton
            disabled={false}
            icon={<ChevronDown aria-hidden="true" size={14} />}
            label="Expand"
            onClick={props.onExpand}
            tooltip="Expand"
          />
        ))}
    </>
  );
}

export function RowOpenLink(props: {
  label: string;
  onClick?(): void;
  path: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            aria-label={props.label}
            className={ROW_ACTION_BUTTON_CLASS}
            {...onLinkOpen(props.onClick)}
            to={props.path}
          >
            <ArrowUpRight aria-hidden="true" size={14} />
          </Link>
        }
      />
      <TooltipContent size="compact">{props.label}</TooltipContent>
    </Tooltip>
  );
}
