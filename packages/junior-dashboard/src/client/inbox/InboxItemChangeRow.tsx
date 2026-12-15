import {
  CircleCheck,
  CircleSlash,
  Inbox,
  Info,
  type LucideIcon,
} from "lucide-react";
import { use, useState, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router";
import {
  inboxItemQuestion,
  type ThreadQuestion,
  type InboxItemChangeRecord,
  userInputQuestionText,
} from "@sentry/junior/api/schema";

import { HoverPreview } from "../components/ui/hover-preview";
import { cn, dashboardMessageCardClass } from "../styles";
import {
  openQuestionItem,
  questionWaits,
  useAskedQuestion,
} from "../threads/threadQuestions";
import {
  TranscriptShowQuestion,
  useAnswerInView,
  useAnswerLinked,
} from "../threads/TranscriptAnswerLinks";
import { PersonReference } from "../components/PersonReference";
import { DisplayText } from "../display-text/DisplayText";
import { useMobileLayout } from "../layoutMedia";
import { personFromUser } from "../person";
import { AnswerSummary, InboxItemActions } from "./InboxItemActions";
import { InboxItemObjects } from "./InboxItemObjects";
import { InboxItemSheet } from "./InboxItemSheet";
import { InboxItemTitle } from "./InboxItemPeople";
import { InboxItemTurnMessage } from "./InboxItemTurnMessage";
import { useQuestionInViewRef } from "./WaitingQuestions";
import {
  answerLine,
  answerRows,
  inboxItemPath,
  inboxItemTitleText,
} from "./inboxItemFormat";

const QUOTE_TITLE_CLASS =
  "min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium text-dashboard-text underline decoration-dashboard-border-heavy underline-offset-2 hover:decoration-current focus-visible:outline-dashboard-focus";

const CHANGE_VERBS = {
  dismissed: "Dismissed",
  submitted: "Answered",
  taken: "Took",
} as const satisfies Record<InboxItemChangeRecord["kind"], string>;

function QuestionPreview(props: {
  children: ReactNode;
  threadId: string;
  question: ThreadQuestion;
  trigger: ReactElement;
}) {
  const { answer } = props.question;
  const request = inboxItemQuestion(props.question.request);
  return (
    <HoverPreview
      className="grid gap-3 p-4 font-sans text-sm text-dashboard-text"
      content={
        <>
          <p className="m-0 break-words text-base font-semibold leading-snug">
            <InboxItemTitle item={props.question} links />
          </p>
          <InboxItemObjects threadId={props.threadId}>
            <DisplayText
              mentions={props.question.mentions}
              text={
                request ? userInputQuestionText(request) : props.question.body
              }
            />
          </InboxItemObjects>
          {request && answer ? (
            <AnswerSummary answer={answer} request={request} />
          ) : null}
        </>
      }
      trigger={props.trigger}
    >
      {props.children}
    </HoverPreview>
  );
}

function ChangeRow(props: {
  threadId: string;
  question: ThreadQuestion;
  record: InboxItemChangeRecord;
}) {
  const { question, record } = props;
  const itemId = record.reviewItemId;
  const showQuestion = use(TranscriptShowQuestion);
  const verb = CHANGE_VERBS[record.kind];
  const form = inboxItemQuestion(question.request);
  const rows =
    record.kind === "submitted" && form && question.answer
      ? answerRows(form, question.answer)
      : [];
  const askLinked = useAnswerLinked(itemId);
  const scrollsToQuestion =
    showQuestion !== undefined && (askLinked || question.turnId !== undefined);
  return (
    <section
      aria-label={`${verb} ${inboxItemTitleText(question)}`}
      className="grid min-w-0 gap-1.5"
    >
      <p className="m-0 flex min-w-0 items-center gap-1.5 border-l-2 border-dashboard-border-emphasis pl-2 text-sm text-dashboard-text-muted">
        <span className="shrink-0">{verb}</span>
        <QuestionPreview
          threadId={props.threadId}
          question={question}
          trigger={
            showQuestion && scrollsToQuestion ? (
              <button
                className={QUOTE_TITLE_CLASS}
                onClick={() =>
                  showQuestion({ itemId, turnId: question.turnId })
                }
                type="button"
              />
            ) : (
              <Link className={QUOTE_TITLE_CLASS} to={inboxItemPath(itemId)} />
            )
          }
        >
          <InboxItemTitle item={question} />
        </QuestionPreview>
      </p>
      {rows.length ? (
        <dl
          className={cn(
            "m-0 grid w-fit max-w-full gap-1.5 px-3.5 py-2 font-sans text-base leading-relaxed",
            dashboardMessageCardClass,
          )}
        >
          {rows.map((row) => (
            <div key={row.label}>
              <dt
                className={
                  rows.length > 1
                    ? "text-xs font-medium text-dashboard-text-muted"
                    : "sr-only"
                }
              >
                {row.label}
              </dt>
              <dd className="m-0 whitespace-pre-wrap break-words">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

export function InboxItemChangeRow(props: {
  threadId: string;
  fallback: ReactNode;
  record: InboxItemChangeRecord;
}) {
  const { question, unavailable } = useAskedQuestion(
    props.threadId,
    props.record.reviewItemId,
  );
  if (unavailable) return props.fallback;
  if (!question) return null;
  return (
    <ChangeRow
      threadId={props.threadId}
      question={question}
      record={props.record}
    />
  );
}

export function InboxItemChangeLabel(props: {
  threadId: string;
  fallback: ReactNode;
  record: InboxItemChangeRecord;
}) {
  const { question } = useAskedQuestion(
    props.threadId,
    props.record.reviewItemId,
  );
  if (!question) return props.fallback;
  return (
    <>
      {CHANGE_VERBS[props.record.kind]}{" "}
      <span className="font-medium text-dashboard-text">
        <InboxItemTitle item={question} />
      </span>
    </>
  );
}

type AskStatus = {
  icon: LucideIcon;
  iconClassName: string;
  label?: ReactNode;
  answer?: string;
  waiting?: boolean;
};

function askStatus(
  question: ThreadQuestion,
  waiting: boolean,
  answerShown: boolean,
): AskStatus {
  const form = inboxItemQuestion(question.request);
  if (waiting) {
    return {
      icon: Inbox,
      iconClassName: "text-dashboard-accent-text",
      label: "Waiting",
      waiting: true,
    };
  }
  if (form && question.answer) {
    return {
      answer: answerShown ? undefined : answerLine(form, question.answer),
      icon: CircleCheck,
      iconClassName: "text-emerald-500",
      label: question.answeredBy ? (
        <>
          Answered by{" "}
          <PersonReference person={personFromUser(question.answeredBy)} />
        </>
      ) : (
        "Answered"
      ),
    };
  }
  if (question.closedAt) {
    return {
      icon: CircleSlash,
      iconClassName: "text-dashboard-text-faint",
      label: "Closed",
    };
  }
  return { icon: Info, iconClassName: "text-dashboard-text-muted" };
}

export function InboxItemAskRow(props: {
  threadId: string;
  fallback: ReactNode;
  itemId: string;
}) {
  const { itemId } = props;
  const { question, unavailable } = useAskedQuestion(props.threadId, itemId);
  const answerShown = useAnswerInView(itemId);
  const waiting = question ? questionWaits(question) : false;
  const inViewRef = useQuestionInViewRef(itemId, waiting);
  const mobile = useMobileLayout();
  const [sheet, setSheet] = useState(false);
  if (sheet && !(mobile && waiting)) setSheet(false);
  if (unavailable) return props.fallback;
  if (!question) return null;
  const verb = inboxItemQuestion(question.request) ? "Asked" : "Added";
  const status = askStatus(question, waiting, answerShown);
  const Icon = status.icon;
  const item = waiting
    ? openQuestionItem(question, {
        threadId: props.threadId,
        itemId,
      })
    : undefined;
  return (
    <section
      aria-label={`${verb} ${inboxItemTitleText(question)}`}
      className={cn(
        "relative grid w-full min-w-0 gap-3 rounded-lg border px-3 py-2.5 font-sans text-sm transition-shadow duration-300 motion-reduce:transition-none data-highlighted:ring-2 data-highlighted:ring-violet-300/50",
        !(waiting && !mobile) && "max-w-[37.5rem]",
        status.waiting
          ? "border-violet-400/40 bg-violet-500/[0.07]"
          : "border-dashboard-border-subtle bg-dashboard-surface-panel",
      )}
      data-inbox-item-ask={itemId}
      ref={inViewRef}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-md",
            status.waiting ? "bg-violet-500/15" : "bg-dashboard-fill-faint",
          )}
        >
          <Icon
            aria-hidden="true"
            className={cn("size-4", status.iconClassName)}
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {mobile && item ? (
            <button
              aria-haspopup="dialog"
              className="flex min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left font-medium text-dashboard-text underline decoration-dashboard-border-heavy underline-offset-2 after:absolute after:inset-0 after:rounded-[inherit] hover:decoration-current focus-visible:outline-dashboard-focus"
              onClick={() => setSheet(true)}
              type="button"
            >
              <span className="min-w-0 truncate">
                <InboxItemTitle item={question} />
              </span>
            </button>
          ) : (
            <QuestionPreview
              threadId={props.threadId}
              question={question}
              trigger={
                <Link
                  className="min-w-0 truncate font-medium text-dashboard-text no-underline hover:underline focus-visible:outline-dashboard-focus"
                  to={inboxItemPath(itemId)}
                />
              }
            >
              <InboxItemTitle item={question} />
            </QuestionPreview>
          )}
          {status.label ? (
            <p className="m-0 flex min-w-0 gap-1 text-xs">
              <span
                className={
                  status.waiting
                    ? "shrink-0 font-medium text-dashboard-accent-text"
                    : "shrink-0 text-dashboard-text-muted"
                }
              >
                {status.label}
              </span>
              {status.answer ? (
                <>
                  <span
                    aria-hidden="true"
                    className="text-dashboard-text-faint"
                  >
                    ·
                  </span>
                  <span
                    className="min-w-0 truncate text-dashboard-text-subtle"
                    title={status.answer}
                  >
                    {status.answer}
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      </div>
      {item && !mobile ? <InboxItemActions item={item} snooze={false} /> : null}
      {item && sheet && mobile ? (
        <InboxItemSheet
          context={<InboxItemTurnMessage item={item} />}
          item={item}
          onClose={() => setSheet(false)}
          snooze={false}
        />
      ) : null}
    </section>
  );
}
