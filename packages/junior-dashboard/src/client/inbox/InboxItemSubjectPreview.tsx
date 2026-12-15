import { useQuery } from "@tanstack/react-query";
import {
  annotationCard,
  type ThreadDetailReport,
  type OwnedObjectAnnotation,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import {
  objectFactFields,
  objectPresentation,
} from "@sentry/junior-plugin-api";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { ChangeSize } from "../components/ChangeSize";
import { ObjectIcon } from "../components/ObjectIcon";
import { OutboundLink } from "../components/OutboundLink";
import { StatusChip } from "../components/StatusChip";
import { threadDetailQueryOptions } from "../threads/queries";
import {
  DisplayText,
  MessageObjectsProvider,
  objectUrlKey,
  sameTypeCard,
  useResolvedObject,
} from "../display-text/DisplayText";
import { cn } from "../styles";
import { AskKindIcon } from "./askKind";
import { inboxItemSubjectHref } from "./inboxItemFormat";

type Subject = InboxItemPayload["subject"];

export function InboxItemSubjectPreview(props: {
  subject: Subject;
  threadId: string | undefined;
  titled?: boolean;
}) {
  return (
    <MessageObjectsProvider>
      <SubjectCard {...props} />
    </MessageObjectsProvider>
  );
}

function SubjectCard(props: {
  subject: Subject;
  threadId: string | undefined;
  titled?: boolean;
}) {
  const { subject } = props;
  const href = subject.url ? inboxItemSubjectHref(subject.url) : undefined;
  const detail = useQuery(threadDetailQueryOptions(props.threadId));
  const live = useResolvedObject(href);
  const { request } = live;
  useEffect(() => {
    if (href) request();
  }, [href, request]);
  const saved = savedCard(detail.data?.annotations, subject, href);
  const card =
    sameTypeCard(live.card, subject.objectType ?? saved?.objectType) ?? saved;
  const title = card?.title ?? subject.object?.title ?? href ?? subject.id;
  const type = card
    ? (card.displayType ?? objectPresentation(card).label)
    : undefined;
  const facts = card ? objectFactFields(card.facts) : [];
  const titled = props.titled ?? true;
  const label =
    card?.label && (!titled || card.label !== card.title)
      ? card.label
      : undefined;
  const linkText = titled ? title : (label ?? title);
  return (
    <section
      aria-label={type ? `${type}: ${title}` : title}
      className={cn(
        "grid min-w-0 gap-2 font-sans text-sm",
        titled && "rounded-lg border border-dashboard-border px-3 py-2.5",
      )}
      data-subject-card=""
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {card ? <ObjectIcon {...card} className="mt-0.5" size={16} /> : null}
        <div
          className={cn(
            "min-w-0 flex-1",
            titled
              ? "grid gap-0.5"
              : "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dashboard-text-muted",
          )}
        >
          {href ? (
            <OutboundLink
              className={cn(
                "min-w-0 break-words hover:underline focus-visible:outline-dashboard-focus",
                titled
                  ? "font-medium text-dashboard-text"
                  : "text-dashboard-text",
              )}
              href={href}
            >
              {linkText}
            </OutboundLink>
          ) : (
            <strong className="min-w-0 break-words font-medium text-dashboard-text">
              {linkText}
            </strong>
          )}
          {card ? (
            <p
              className={cn(
                "m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dashboard-text-muted",
                !titled && "contents",
              )}
            >
              {titled && label ? (
                <span className="min-w-0 break-words">{label}</span>
              ) : null}
              {card.status ? (
                <StatusChip size="compact" tone={objectPresentation(card).tone}>
                  {card.status}
                </StatusChip>
              ) : null}
              {facts.map((field) => (
                <span className="min-w-0 break-words" key={field.key}>
                  <span className="text-dashboard-text-faint">
                    {field.label}
                  </span>{" "}
                  {field.value}
                </span>
              ))}
              {!titled || card.facts?.type !== "code_change" ? null : (
                <ChangeSize size={card.facts} />
              )}
            </p>
          ) : null}
        </div>
      </div>
      {card?.description ? (
        <SubjectDescription
          label={`description of ${title}`}
          text={card.description}
        />
      ) : null}
    </section>
  );
}

function SubjectDescription(props: { label: string; text: string }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () =>
      setMore(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);
  return (
    <div className="grid min-w-0 justify-items-start gap-1 border-l-2 border-dashboard-border pl-3">
      <div className="min-w-0 justify-self-stretch" id={id}>
        {open ? (
          <DisplayText document text={props.text} />
        ) : (
          <div
            className="line-clamp-2 text-xs leading-5 text-dashboard-text-muted"
            ref={ref}
          >
            <DisplayText inline text={props.text} />
          </div>
        )}
      </div>
      {more || open ? (
        <button
          aria-controls={id}
          aria-expanded={open}
          aria-label={`${open ? "Show less" : "Show more"} of the ${props.label}`}
          className="cursor-pointer rounded-sm border-0 bg-transparent p-0 font-sans text-xs font-medium text-dashboard-text-muted hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

export function SubjectMergeConflict(props: { subject: Subject }) {
  return (
    <MessageObjectsProvider>
      <MergeConflict {...props} />
    </MessageObjectsProvider>
  );
}

function MergeConflict(props: { subject: Subject }) {
  if (useCodeChangeFacts(props.subject)?.mergeable !== false) return null;
  return (
    <p
      className="m-0 flex items-center gap-1.5 text-sm text-dashboard-text-muted"
      data-merge-conflict=""
    >
      <AskKindIcon kind="FYI" />
      Merge conflict
    </p>
  );
}

export function useCodeChangeCard(subject: Subject | undefined) {
  const href =
    subject?.objectType === "code_change" && subject.url
      ? inboxItemSubjectHref(subject.url)
      : undefined;
  const { card, request } = useResolvedObject(href);
  useEffect(() => {
    if (href) request();
  }, [href, request]);
  return card?.facts?.type === "code_change" ? card : undefined;
}

export function useCodeChangeFacts(subject: Subject | undefined) {
  const facts = useCodeChangeCard(subject)?.facts;
  return facts?.type === "code_change" ? facts : undefined;
}

function savedCard(
  annotations: ThreadDetailReport["annotations"],
  subject: Subject,
  href: string | undefined,
): OwnedObjectAnnotation | undefined {
  const key = href ? objectUrlKey(href) : undefined;
  const annotation = annotations?.find(
    (candidate) =>
      candidate.kind === "object" &&
      (candidate.key === subject.id ||
        (key !== undefined &&
          Boolean(candidate.url) &&
          objectUrlKey(candidate.url ?? "") === key)),
  );
  return annotation ? annotationCard(annotation) : undefined;
}
