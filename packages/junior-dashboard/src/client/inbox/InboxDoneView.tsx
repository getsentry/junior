import { ArrowUpRight, Check, X } from "lucide-react";
import { Link } from "react-router";
import {
  inboxItemQuestion,
  type InboxItemPayload,
  userInputQuestionText,
} from "@sentry/junior/api/schema";

import { DisplayText } from "../display-text/DisplayText";
import { ToggleSheet } from "../components/BottomSheet";
import { useMobileLayout } from "../layoutMedia";
import { cn } from "../styles";
import {
  INBOX_ROW_DETAIL_CLASS,
  inboxCardClass,
  inboxRowButtonClass,
} from "./inboxRowStyles";
import { InboxSection } from "./InboxSection";
import { doneSections } from "./inboxModel";
import { InboxItemActions } from "./InboxItemActions";
import { InboxItemObjects } from "./InboxItemObjects";
import { InboxItemSubjectPreview } from "./InboxItemSubjectPreview";
import {
  answerLine,
  itemThreadId,
  itemOwnerLinkLabel,
  itemThreadHidden,
  itemOwnerPath,
  inboxItemText,
} from "./inboxItemFormat";
import { formatRelativeTime } from "../time";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { InboxItemCloser, InboxItemTitle } from "./InboxItemPeople";
import { inboxItemTitleText } from "./inboxItemFormat";

function outcomeOf(item: InboxItemPayload): string | undefined {
  const question = inboxItemQuestion(item.request);
  if (question && item.answer) return answerLine(question, item.answer);
  return item.closeAction ?? item.closeReason;
}

function DoneRow(props: {
  expanded: boolean;
  item: InboxItemPayload;
  onToggle(): void;
  title?: string;
}) {
  const { item } = props;
  const mobile = useMobileLayout();
  const expanded = props.expanded && !mobile;
  const dismissed = item.status === "dismissed";
  const outcome = outcomeOf(item);
  const question = inboxItemQuestion(item.request);
  const text =
    item.kind === "notice" || !question
      ? inboxItemText(item)
      : userInputQuestionText(question);
  const regionId = `inbox-done-${item.id}`;
  const Icon = dismissed ? X : Check;
  const detail = (
    <div
      aria-label={`${inboxItemTitleText(item)}: how it closed`}
      className={cn(
        mobile ? "grid min-w-0 p-4" : INBOX_ROW_DETAIL_CLASS,
        "gap-4 font-sans text-sm",
      )}
      id={regionId}
      role="region"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-dashboard-border pb-3">
        <span
          className={cn(fadeOverflowClass, "text-dashboard-text-muted")}
          ref={fadeWhenOverflowing}
        >
          {props.title}
        </span>
        {itemThreadHidden(item) ? null : (
          <Link
            className="ml-auto inline-flex items-center gap-1.5 font-medium text-dashboard-text no-underline hover:underline focus-visible:outline-dashboard-focus"
            to={itemOwnerPath(item, { askItemId: item.id })}
          >
            {itemOwnerLinkLabel(item)}
            <ArrowUpRight aria-hidden="true" size={14} />
          </Link>
        )}
      </div>
      <InboxItemObjects threadId={itemThreadId(item)}>
        <DisplayText mentions={item.mentions} text={text} />
        {item.subject.url ? (
          <InboxItemSubjectPreview
            threadId={itemThreadId(item)}
            subject={item.subject}
          />
        ) : null}
      </InboxItemObjects>
      <InboxItemActions item={item} />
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
        className={inboxRowButtonClass(expanded)}
        data-inbox-row={item.id}
        onClick={props.onToggle}
        type="button"
      >
        <Icon
          aria-hidden="true"
          className="mt-[0.25rem] size-3.5 text-dashboard-text-faint"
        />
        <span className="grid min-w-0 gap-0.5">
          <span
            className={cn(
              fadeOverflowClass,
              "font-display text-base font-medium leading-snug text-dashboard-text",
            )}
            ref={fadeWhenOverflowing}
          >
            <InboxItemTitle item={item} />
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs leading-tight text-dashboard-text-muted">
            {outcome ? (
              <span
                className={cn(fadeOverflowClass, "text-dashboard-text")}
                ref={fadeWhenOverflowing}
              >
                {outcome}
              </span>
            ) : null}
            <span className="shrink-0">
              {outcome ? "· " : ""}
              <InboxItemCloser card={false} item={item} />
            </span>
          </span>
        </span>
        <span className="flex items-center gap-1.5 pt-0.5 text-xs tabular-nums text-dashboard-text-faint">
          {dismissed ? (
            <span className="font-medium text-dashboard-text-muted">
              Dismissed
            </span>
          ) : null}
          {formatRelativeTime(item.closedAt ?? item.updatedAt)}
        </span>
      </button>
      {mobile ? (
        <ToggleSheet
          label={inboxItemTitleText(item)}
          onDismiss={props.onToggle}
          open={props.expanded}
          size="content"
          title={<InboxItemTitle item={item} />}
        >
          {detail}
        </ToggleSheet>
      ) : expanded ? (
        detail
      ) : null}
    </li>
  );
}

export function InboxDoneView(props: {
  collapsed: ReadonlySet<string>;
  expandedKey?: string;
  items: readonly InboxItemPayload[];
  nowMs: number;
  onToggle(key: string): void;
  onToggleSection(key: string): void;
  titleOf(threadId: string | undefined): string | undefined;
}) {
  return (
    <div className="grid">
      {doneSections(props.items, props.nowMs).map((section) => (
        <InboxSection
          collapsed={props.collapsed.has(`done:${section.key}`)}
          count={section.items.length}
          key={section.key}
          label={section.label}
          onToggle={() => props.onToggleSection(`done:${section.key}`)}
        >
          {section.items.map((item) => (
            <DoneRow
              expanded={item.id === props.expandedKey}
              item={item}
              key={item.id}
              onToggle={() => props.onToggle(item.id)}
              title={props.titleOf(itemThreadId(item))}
            />
          ))}
        </InboxSection>
      ))}
    </div>
  );
}
