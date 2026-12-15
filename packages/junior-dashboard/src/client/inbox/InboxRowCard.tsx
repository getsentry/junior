import { CornerDownRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  inboxItemQuestion,
  type InboxItemActionBody,
  type InboxItemPayload,
  type InboxSnoozeWake,
} from "@sentry/junior/api/schema";

import { ClampedDisplayText } from "../display-text/DisplayText";
import { cn } from "../styles";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { FoldedNotice } from "./FoldedNotice";
import { AutomationAlertDetails } from "./InboxAutomationRow";
import { Pill } from "./inboxAsks";
import { inboxItemKind, legacyTextRepeatsHead } from "./inboxModel";
import { InboxItemActions } from "./InboxItemActions";
import { InboxItemObjects } from "./InboxItemObjects";
import {
  InboxItemSubjectPreview,
  SubjectMergeConflict,
} from "./InboxItemSubjectPreview";
import { InboxItemTurnMessage, ReplyNoticeText } from "./InboxItemTurnMessage";
import type { InboxCardActions } from "./RowHoverActions";
import { RowDismissButton } from "./RowDismissButton";
import { RowSnoozeButton } from "./RowSnoozeDismiss";
import { wakeReasonText } from "./snoozeSentences";
import { InboxItemTitle } from "./InboxItemPeople";
import {
  itemThreadId,
  itemNeedsViewer,
  itemOwnerPath,
  inboxItemText,
  inboxItemTitleText,
} from "./inboxItemFormat";

export function InboxRowCard(props: {
  actions?: InboxCardActions;
  headTitled: boolean;
  item: InboxItemPayload;
  notices: readonly InboxItemPayload[];
  onAction?(item: InboxItemPayload, body: InboxItemActionBody): Promise<void>;
  primaryAction?: ReactNode;
  rowActions?: ReactNode;
  take?: string;
  wake?: InboxSnoozeWake | undefined;
}) {
  const { actions, item, onAction } = props;
  const text = inboxItemText(item);
  const showBody =
    text.trim() !== "" &&
    (item.kind === "notice" || !inboxItemQuestion(item.request)) &&
    !(props.headTitled && legacyTextRepeatsHead(item, text));
  const kind = inboxItemKind(item);
  const look = props.primaryAction ? "narrow" : undefined;
  const notices = props.notices.map((notice) => (
    <FoldedNotice
      key={notice.id}
      notice={notice}
      onAction={onAction ? (body) => onAction(notice, body) : undefined}
    />
  ));
  const cardActions =
    actions || props.rowActions ? (
      <>
        {actions?.onDismiss ? (
          <RowDismissButton look={look} onClick={actions.onDismiss} />
        ) : null}
        {actions?.onSnooze ? (
          <RowSnoozeButton
            eventSnooze={actions.eventSnooze}
            look={look}
            onOpenChange={actions.onSnoozeMenu}
            onSnooze={actions.onSnooze}
            open={actions.snoozeMenuOpen}
          />
        ) : null}
        {props.rowActions}
        {props.primaryAction}
      </>
    ) : undefined;
  return (
    <section
      aria-label={inboxItemTitleText(item)}
      className={cn(
        "grid min-w-0 font-sans text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus",
        props.headTitled
          ? "gap-3 rounded-md"
          : "gap-2 rounded-lg border border-dashboard-border bg-dashboard-surface-panel p-3",
      )}
      data-inbox-card={item.id}
      data-inbox-item
      tabIndex={-1}
    >
      {props.headTitled ? null : (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <Pill
              pill={{
                count: 1,
                key: kind,
                kind,
                name: kind,
                label: kind,
                strong: itemNeedsViewer(item),
              }}
            />
            <h4
              className={cn(
                fadeOverflowClass,
                "m-0 text-sm font-semibold text-dashboard-text",
              )}
              ref={fadeWhenOverflowing}
            >
              <InboxItemTitle item={item} links />
            </h4>
          </div>
          {item.addedByLabel ? (
            <Link
              className="flex min-w-0 items-center gap-1 justify-self-start rounded-sm text-xs text-dashboard-text-muted no-underline hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
              to={itemOwnerPath(item)}
            >
              <CornerDownRight
                aria-hidden="true"
                className="shrink-0"
                size={12}
              />
              <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
                {item.addedByLabel}
              </span>
            </Link>
          ) : null}
          {props.wake ? (
            <p className="m-0 text-xs text-dashboard-text-muted">
              {wakeReasonText(props.wake)}
            </p>
          ) : null}
        </>
      )}
      <InboxItemObjects threadId={itemThreadId(item)}>
        {showBody && item.subject.kind === "reply" ? (
          <ReplyNoticeText
            item={item}
            label={inboxItemTitleText(item)}
            preview={text}
          />
        ) : showBody ? (
          <ClampedDisplayText
            className="max-w-[80ch] leading-6"
            label={inboxItemTitleText(item)}
            lines={4}
            mentions={item.mentions}
            text={text}
          />
        ) : null}
        {item.subject.url && !inboxItemQuestion(item.request) ? (
          <InboxItemSubjectPreview
            threadId={itemThreadId(item)}
            subject={item.subject}
            titled={!props.headTitled || !item.subject.object?.title}
          />
        ) : null}
      </InboxItemObjects>
      {item.owner.kind === "automation" ? (
        <AutomationAlertDetails automationId={item.owner.id} />
      ) : null}
      <SubjectMergeConflict subject={item.subject} />
      {inboxItemQuestion(item.request) ? null : notices}
      <InboxItemActions
        context={<InboxItemTurnMessage item={item} />}
        dismiss={!cardActions}
        extra={cardActions}
        item={item}
        onAction={onAction ? (body) => onAction(item, body) : undefined}
        take={props.take ?? false}
      />
      {inboxItemQuestion(item.request) ? notices : null}
    </section>
  );
}
